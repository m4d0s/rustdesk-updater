#!/usr/bin/env ucode
'use strict';

import { popen, access, readfile, open } from 'fs';

const BASE = '/opt/rustdesk-updater';
const BACKUPS = BASE + '/backups';
const LOGS = BASE + '/logs';
const STATE = BASE + '/last-check.json';
const LOCK = '/var/lock/rustdesk-updater.lock';
const UPDATER = '/usr/libexec/rustdesk-updater';
const PIDFILE = '/var/run/rustdesk-updater.pid';
const STARTED = '/var/run/rustdesk-updater.started';
const LAUNCH_ERR = '/var/run/rustdesk-updater.launch';
const LAST_TASK = BASE + '/last-task.json';
const PKG_VERSION_FILE = '/usr/share/rustdesk-updater/version';
const RUN_ENV = 'RUSTDESK_UPDATER_SOURCE=luci ';
/* Сколько ждать подтверждения, что фоновая задача запустилась, мс. */
const START_TIMEOUT = 10000;

/*
 * Выполняет команду и отдельно получает её код завершения.
 * Не полагается на результат popen.close().
 */
function execute(cmd) {
	let p = popen(
		'(' + cmd + '); rc=$?; printf "\\n__RUSTDESK_RC__%s\\n" "$rc"',
		'r'
	);

	if (!p)
		return {
			success: false,
			output: 'Не удалось запустить команду',
			exit_code: -1
		};

	let raw = p.read('all') ?? '';
	p.close();

	raw = trim(raw);

	let lines = split(raw, '\n');
	let last = lines[length(lines) - 1];

	if (!match(last, /^__RUSTDESK_RC__[0-9]+$/))
		return {
			success: false,
			output: raw || 'Команда не вернула результат',
			exit_code: -1
		};

	let code = int(substr(last, length('__RUSTDESK_RC__')));
	let output = join('\n', slice(lines, 0, length(lines) - 1));

	return {
		success: code == 0,
		output: trim(output),
		exit_code: code
	};
}

function shellquote(value) {
	return "'" + replace('' + value, "'", "'\\''") + "'";
}

function validDate(value) {
	return type(value) == 'string' &&
		match(value, /^[0-9]{8}$/) != null;
}

function validVersion(value) {
	return type(value) == 'string' &&
		match(value, /^[0-9]+\.[0-9]+\.[0-9]+$/) != null;
}

function readJson(path) {
	let raw = readfile(path);

	if (!raw)
		return {};

	let data = null;

	try {
		data = json(raw);
	}
	catch (e) {
		data = null;
	}

	return type(data) == 'object' ? data : {};
}

function readState() {
	return readJson(STATE);
}

function stateValue(state, key, fallback) {
	let value = state[key];

	return (type(value) == 'string' && value != '') ? value : fallback;
}

/* Возвращает номер версии (X.Y.Z) из вывода "hbbs 1.1.14" или null. */
function binaryVersion(path) {
	if (!access(path))
		return { version: null, text: 'не найден' };

	let result = execute(shellquote(path) + ' --version 2>&1 | head -n 1');
	let found = match(result.output ?? '', /[0-9]+\.[0-9]+\.[0-9]+/);

	if (found)
		return { version: found[0], text: found[0] };

	return {
		version: null,
		text: result.output || (result.success ? 'неизвестно' : 'ошибка получения версии')
	};
}

function binarySha256(path) {
	if (!access(path))
		return '—';

	let result = execute('sha256sum ' + shellquote(path) + ' 2>/dev/null');

	if (!result.success || result.output == '')
		return '—';

	return split(result.output, ' ')[0] ?? '—';
}

/* Пишет строку в общий журнал дополнения (тот же файл, что у скрипта). */
function journal(level, message) {
	let t = localtime();
	let path = sprintf('%s/updater%04d%02d%02d.log', LOGS, t.year, t.mon, t.mday);
	let f = open(path, 'a');

	if (!f)
		return;

	f.write(sprintf('[%02d:%02d:%02d][%s:luci] %s\n',
		t.hour, t.min, t.sec, level, message));
	f.close();
}

/*
 * Задача, которая сейчас выполняется: { pid, action } или null.
 * Задачей считается только живой процесс скрипта обновления из PID-файла,
 * а не любой процесс, случайно унаследовавший файл блокировки.
 */
function runningTask() {
	let raw = trim(readfile(PIDFILE) ?? '');
	let m = match(raw, /^([0-9]+)[ \t]*([a-z]*)$/);

	if (!m)
		return null;

	let alive = execute(
		'tr "\\000" " " < /proc/' + m[1] + '/cmdline 2>/dev/null | ' +
		'grep -q "libexec/rustdesk-updater "'
	);

	if (!alive.success)
		return null;

	return { pid: int(m[1]), action: m[2] };
}

function isBusy() {
	if (!access(LOCK))
		return false;

	if (execute('flock -n ' + shellquote(LOCK) + ' true 2>/dev/null').success)
		return false;

	return runningTask() != null;
}

const ACTION_NAMES = {
	check: 'проверка обновлений',
	update: 'установка/обновление',
	reinstall: 'переустановка',
	auto: 'запуск по расписанию',
	rollback: 'откат',
	delete: 'удаление компонентов'
};

function busyMessage() {
	let task = runningTask();
	let name = task ? (ACTION_NAMES[task.action] ?? task.action) : null;

	return name ? 'Уже выполняется: ' + name : 'Обновление или откат уже выполняется';
}

/* Строка подтверждения запуска: "<token> running|busy|error <текст>". */
function readStarted(token) {
	let raw = trim(readfile(STARTED) ?? '');
	let m = match(raw, /^([^ ]+) ([a-z]+) ?(.*)$/);

	if (!m || m[1] != token)
		return null;

	return { state: m[2], text: m[3] };
}

/*
 * Запускает задачу скрипта обновления в фоне и ждёт, пока она подтвердит
 * запуск. До 1.3.5 задача запускалась через nohup, которого нет в busybox
 * OpenWrt: LuCI сообщал «запущено», а скрипт не стартовал вовсе.
 */
function background(args) {
	if (isBusy()) {
		journal('WARN', 'Запуск «' + args + '» отклонён: ' + busyMessage());
		return {
			success: false,
			busy: true,
			output: busyMessage()
		};
	}

	let token = trim(readfile('/proc/sys/kernel/random/uuid') ?? '');
	if (!token)
		token = sprintf('t%d', time());

	journal('INFO', 'Запрошено из LuCI: ' + args);

	/*
	 * setsid отвязывает задачу от rpcd; если его нет, задача всё равно
	 * уходит в фон. Ошибки запуска (до того, как скрипт откроет журнал)
	 * попадают в LAUNCH_ERR.
	 */
	let result = execute(
		'cd / && : > ' + shellquote(LAUNCH_ERR) + ' && ' +
		'export ' + RUN_ENV + 'RUSTDESK_UPDATER_TOKEN=' + shellquote(token) + ' && ' +
		'( if command -v setsid >/dev/null 2>&1; then exec setsid ' +
		shellquote(UPDATER) + ' ' + args + '; else exec ' +
		shellquote(UPDATER) + ' ' + args + '; fi ) ' +
		'</dev/null >/dev/null 2>>' + shellquote(LAUNCH_ERR) + ' &'
	);

	if (!result.success) {
		let msg = 'Не удалось запустить «' + args + '»: ' +
			(result.output || 'код ' + result.exit_code);
		journal('ERROR', msg);
		return { success: false, output: msg };
	}

	let started = null;

	for (let waited = 0; waited < START_TIMEOUT; waited += 200) {
		started = readStarted(token);
		if (started)
			break;
		sleep(200);
	}

	if (!started) {
		let err = trim(readfile(LAUNCH_ERR) ?? '');
		let msg = 'Задача «' + args + '» не запустилась за ' +
			(START_TIMEOUT / 1000) + ' с' + (err ? ': ' + err : '');

		journal('ERROR', msg);
		return { success: false, output: msg };
	}

	if (started.state == 'busy') {
		journal('WARN', 'Запуск «' + args + '» отклонён скриптом: ' + started.text);
		return { success: false, busy: true, output: started.text || busyMessage() };
	}

	if (started.state != 'running') {
		let msg = 'Задача «' + args + '» не запустилась: ' + started.text;
		journal('ERROR', msg);
		return { success: false, output: msg };
	}

	journal('INFO', 'Задача «' + args + '» подтвердила запуск, PID ' + started.text);
	return { success: true, token: token, pid: int(started.text) };
}

function backgroundResult(args, startedMessage) {
	let result = background(args);

	return {
		success: result.success,
		busy: result.busy ?? false,
		token: result.token ?? '',
		output: result.success ? startedMessage : result.output
	};
}

/* Список корректных резервных копий в порядке убывания версии. */
const BACKUP_LIST =
	'for d in ' + shellquote(BACKUPS) + '/*/; do ' +
	'[ -d "$d" ] || continue; ' +
	'v=${d%/}; v=${v##*/}; ' +
	'echo "$v" | grep -Eq "^[0-9]+\\.[0-9]+\\.[0-9]+$" || continue; ' +
	'[ "$(cat "$d/version" 2>/dev/null)" = "$v" ] || continue; ' +
	'[ -s "$d/hbbs" ] && [ -s "$d/hbbr" ] || continue; ';

const VERSION_SORT = ' | sort -t. -k1,1nr -k2,2nr -k3,3nr';

function backupExists(version) {
	if (!validVersion(version))
		return false;

	let dir = BACKUPS + '/' + version;

	return execute(
		'[ -s ' + shellquote(dir + '/hbbs') + ' ] && ' +
		'[ -s ' + shellquote(dir + '/hbbr') + ' ] && ' +
		'[ "$(cat ' + shellquote(dir + '/version') +
		' 2>/dev/null)" = ' + shellquote(version) + ' ] && ' +
		'h1=$(sha256sum ' + shellquote(dir + '/hbbs') + ') && ' +
		'h1=${h1%% *} && ' +
		'h2=$(sha256sum ' + shellquote(dir + '/hbbr') + ') && ' +
		'h2=${h2%% *} && ' +
		'[ "$h1" = "$(cat ' + shellquote(dir + '/hbbs.sha256') + ' 2>/dev/null)" ] && ' +
		'[ "$h2" = "$(cat ' + shellquote(dir + '/hbbr.sha256') + ' 2>/dev/null)" ]'
	).success;
}

const methods = {
	is_busy: {
		call: function() {
			return { busy: isBusy() };
		}
	},

	get_status: {
		call: function() {
			let hbbs = execute('pidof hbbs');
			let hbbr = execute('pidof hbbr');
			let state = readState();
			let vs = binaryVersion('/usr/bin/hbbs');
			let vr = binaryVersion('/usr/bin/hbbr');
			let hbbsRunning = hbbs.success && hbbs.output != '';
			let hbbrRunning = hbbr.success && hbbr.output != '';
			let mismatch = vs.version != null && vr.version != null &&
				vs.version != vr.version;

			return {
				/* Чистые номера версий (X.Y.Z) или пустая строка. */
				hbbs_version: vs.version ?? '',
				hbbr_version: vr.version ?? '',
				/* Текст для отображения (версия или причина ошибки). */
				hbbs_version_text: vs.text,
				hbbr_version_text: vr.text,
				/* Пара считается установленной только при одинаковых версиях. */
				installed: vs.version != null && vs.version == vr.version,
				mismatch: mismatch,
				/* Есть хотя бы один файл (в том числе повреждённая пара). */
				present: !!(access('/usr/bin/hbbs') || access('/usr/bin/hbbr')),
				hbbs_sha256: binarySha256('/usr/bin/hbbs'),
				hbbr_sha256: binarySha256('/usr/bin/hbbr'),
				hbbs_running: hbbsRunning,
				hbbr_running: hbbrRunning,
				running: hbbsRunning && hbbrRunning,
				busy: isBusy(),
				busy_action: runningTask()?.action ?? '',
				/* Результат последней завершённой задачи (код, время). */
				last_task: readJson(LAST_TASK),
				package_version: trim(readfile(PKG_VERSION_FILE) ?? ''),

				last_check_time: stateValue(state, 'checked_at', 'Проверок пока нет'),
				last_check_status: stateValue(state, 'status', 'unknown'),
				last_check_message: stateValue(state, 'message', '—'),
				latest_version: stateValue(state, 'latest_version', ''),
				latest_sha256: stateValue(state, 'sha256', ''),
				arch: stateValue(state, 'arch', '')
			};
		}
	},

	get_backups: {
		call: function() {
			let result = execute(
				BACKUP_LIST + 'echo "$v"; done' + VERSION_SORT
			);

			return {
				success: result.success,
				output: result.output
			};
		}
	},

	get_backups_details: {
		call: function() {
			let result = execute(
				BACKUP_LIST +
				'h1=$(sha256sum "$d/hbbs") || continue; h1=${h1%% *}; ' +
				'h2=$(sha256sum "$d/hbbr") || continue; h2=${h2%% *}; ' +
				'e1=$(cat "$d/hbbs.sha256" 2>/dev/null) || continue; ' +
				'e2=$(cat "$d/hbbr.sha256" 2>/dev/null) || continue; ' +
				'[ "$h1" = "$e1" ] && [ "$h2" = "$e2" ] || continue; ' +
				'c=$(head -n 1 "$d/comment" 2>/dev/null | tr "|" "/"); ' +
				'echo "$v|$h1|$h2|$c"; done' + VERSION_SORT
			);

			return {
				success: result.success,
				output: result.output
			};
		}
	},

	run_action: {
		args: {
			action: 'action'
		},

		call: function(req) {
			let action = req.args?.action;

			if (action == 'check') {
				if (isBusy())
					return {
						success: false,
						busy: true,
						output: busyMessage()
					};

				let result = execute(
					RUN_ENV + shellquote(UPDATER) + ' check 2>&1'
				);

				return {
					success: result.success,
					output: result.output,
					exit_code: result.exit_code
				};
			}

			if (action == 'update')
				return backgroundResult('update', 'Обновление запущено');

			if (action == 'reinstall')
				return backgroundResult('reinstall', 'Переустановка запущена');

			if (action == 'delete')
				return backgroundResult('delete', 'Удаление компонентов запущено');

			return {
				success: false,
				output: 'Недопустимое действие'
			};
		}
	},

	/* Оставлены для совместимости с интерфейсом 1.2. */
	delete_components: {
		call: function() {
			return backgroundResult('delete', 'Удаление компонентов запущено');
		}
	},

	reinstall: {
		call: function() {
			return backgroundResult('reinstall', 'Переустановка запущена');
		}
	},

	rollback_version: {
		args: {
			version: 'version'
		},

		call: function(req) {
			let version = req.args?.version;

			if (!validVersion(version))
				return {
					success: false,
					output: 'Некорректный номер версии'
				};

			if (!backupExists(version))
				return {
					success: false,
					output: 'Резервная копия не найдена или повреждена'
				};

			return backgroundResult(
				'rollback ' + shellquote(version),
				'Откат на версию ' + version + ' запущен'
			);
		}
	},

	get_log: {
		args: {
			date: 'date'
		},

		call: function(req) {
			let date = req.args?.date;

			if (!validDate(date))
				return {
					success: false,
					output: 'Неверная дата'
				};

			let path = LOGS + '/updater' + date + '.log';

			if (!access(path))
				return {
					success: true,
					output: '',
					message: 'За эту дату журнал отсутствует'
				};

			let result = execute(
				'tail -n 500 ' + shellquote(path)
			);

			return {
				success: result.success,
				output: result.output
			};
		}
	},

	list_logs: {
		call: function() {
			let result = execute(
				'for f in ' + shellquote(LOGS) + '/updater*.log; do ' +
				'[ -f "$f" ] || continue; ' +
				'b=${f##*/}; b=${b#updater}; b=${b%.log}; ' +
				'case "$b" in [0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9]) echo "$b";; esac; ' +
				'done | sort -r'
			);

			return {
				success: result.success,
				output: result.output
			};
		}
	}
};

return {
	'luci.rustdesk-updater': methods
};
