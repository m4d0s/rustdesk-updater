'use strict';
'require view';
'require form';
'require rpc';
'require ui';

var callStatus = rpc.declare({
	object: 'luci.rustdesk-updater',
	method: 'get_status',
	expect: {}
});

var callBackups = rpc.declare({
	object: 'luci.rustdesk-updater',
	method: 'get_backups_details',
	expect: {}
});

var callListLogs = rpc.declare({
	object: 'luci.rustdesk-updater',
	method: 'list_logs',
	expect: {}
});

var callLog = rpc.declare({
	object: 'luci.rustdesk-updater',
	method: 'get_log',
	params: ['date'],
	expect: {}
});

var callAction = rpc.declare({
	object: 'luci.rustdesk-updater',
	method: 'run_action',
	params: ['action'],
	expect: {}
});

var callRollback = rpc.declare({
	object: 'luci.rustdesk-updater',
	method: 'rollback_version',
	params: ['version'],
	expect: {}
});

var callIsBusy = rpc.declare({
	object: 'luci.rustdesk-updater',
	method: 'is_busy',
	expect: {}
});

var VERSION_RE = /^\d+\.\d+\.\d+$/;
var TASK_NAMES = {
	check: _('проверка обновлений'),
	update: _('установка/обновление'),
	reinstall: _('переустановка'),
	auto: _('запуск по расписанию'),
	rollback: _('откат'),
	delete: _('удаление компонентов')
};
var POLL_INTERVAL = 1500;
/* Дольше максимального времени работы скрипта (сторож прерывает через 18 минут). */
var POLL_TIMEOUT = 1200000;
/*
 * Сколько ждать результата задачи после того, как блокировка снята:
 * если результата нет, задача была убита, не успев его записать.
 */
var RESULT_GRACE = 6000;

function notify(message, type) {
	var el = E('div', {
		'class': 'rdu-toast rdu-toast-' + (type || 'info')
	}, [E('p', {}, [String(message || '')])]);

	document.body.appendChild(el);

	var timer = setTimeout(function() {
		if (el.parentNode) {
			el.classList.add('rdu-toast-out');
			setTimeout(function() {
				if (el.parentNode)
					el.parentNode.removeChild(el);
			}, 400);
		}
	}, type === 'error' ? 8000 : 5000);

	el.addEventListener('click', function(ev) {
		ev.stopPropagation();
		if (el.parentNode)
			el.parentNode.removeChild(el);
		clearTimeout(timer);
	});

	return el;
}

function delay(ms) {
	return new Promise(function(resolve) {
		setTimeout(resolve, ms);
	});
}

function clearNode(node) {
	while (node.firstChild)
		node.removeChild(node.firstChild);
}

function addText(parent, tag, className, value) {
	var el = E(tag, { 'class': className || '' }, [
		String(value == null ? '—' : value)
	]);
	parent.appendChild(el);
	return el;
}

function makeButton(label, action, className, extra) {
	var attrs = {
		'class': className || 'btn',
		'type': 'button',
		'data-rdu-action': action
	};

	if (extra) {
		Object.keys(extra).forEach(function(key) {
			attrs[key] = extra[key];
		});
	}

	return E('button', attrs, [label]);
}

function splitLines(value) {
	return String(value || '').trim().split(/\r?\n/).filter(Boolean);
}

function formatDate(date) {
	var y = date.getFullYear();
	var m = String(date.getMonth() + 1).padStart(2, '0');
	var d = String(date.getDate()).padStart(2, '0');

	return '' + y + m + d;
}

function parseDate(key) {
	return new Date(
		Number(key.slice(0, 4)),
		Number(key.slice(4, 6)) - 1,
		Number(key.slice(6, 8))
	);
}

function localDate(date) {
	return date.toLocaleDateString('ru-RU', {
		day: '2-digit',
		month: 'long',
		year: 'numeric'
	});
}

function shortSha256(value) {
	var h = String(value == null ? '' : value).trim().toLowerCase();

	if (!/^[0-9a-f]{64}$/.test(h))
		return h || '—';

	return h.slice(0, 6) + '...' + h.slice(-6);
}

function validVersion(value) {
	return VERSION_RE.test(String(value || ''));
}

function statusLine(label, value, title) {
	var attrs = title ? { 'title': title } : {};

	return E('div', { 'class': 'rdu-status-row' }, [
		E('span', { 'class': 'rdu-label' }, [label]),
		E('strong', attrs, [String(value == null || value === '' ? '—' : value)])
	]);
}

function describeTask(task) {
	if (!task || !task.action)
		return null;

	var name = TASK_NAMES[task.action] || task.action;
	var code = Number(task.exit_code);
	var text = name + (task.arg ? ' ' + task.arg : '') + ': ' +
		(code === 0 ? _('успешно') : _('ошибка, код %s').format(task.exit_code));

	if (task.finished_at)
		text += ', ' + task.finished_at;
	if (task.duration != null)
		text += ' (' + task.duration + ' ' + _('с') + ')';

	return text;
}

/* Раскрашивает строки журнала по уровню. */
function fillLog(pre, text) {
	clearNode(pre);

	String(text).split('\n').forEach(function(line) {
		var cls = '';

		if (/^\++ /.test(line))
			cls = 'rdu-log-line-trace';
		else if (/\[ERROR:/.test(line))
			cls = 'rdu-log-line-error';
		else if (/\[WARN:/.test(line))
			cls = 'rdu-log-line-warn';

		pre.appendChild(E('span', cls ? { 'class': cls } : {}, [line + '\n']));
	});
}

function box(title) {
	return E('div', { 'class': 'rdu-box' }, [E('h3', {}, [title])]);
}

function updateButtonLabel(status) {
	if (!status || !status.installed)
		return _('Установить');

	if (validVersion(status.latest_version) &&
	    status.hbbs_version === status.latest_version)
		return _('Переустановить');

	return _('Установить обновление');
}

function renderStatus(container, status) {
	clearNode(container);

	if (!status) {
		addText(container, 'p', 'error', _('Не удалось получить состояние сервера'));
		return;
	}

	var boxEl = box(_('Состояние сервера'));
	var services = E('div', { 'class': 'rdu-grid' });

	[
		{
			name: 'HBBS',
			version: status.hbbs_version_text || status.hbbs_version,
			sha256: status.hbbs_sha256,
			running: status.hbbs_running
		},
		{
			name: 'HBBR',
			version: status.hbbr_version_text || status.hbbr_version,
			sha256: status.hbbr_sha256,
			running: status.hbbr_running
		}
	].forEach(function(item) {
		var card = E('div', { 'class': 'rdu-card' });

		card.appendChild(E('h3', {}, [item.name]));
		card.appendChild(statusLine(_('Версия'), item.version));
		card.appendChild(statusLine(_('Состояние'),
			item.running ? _('Работает') : _('Остановлен')));
		card.appendChild(statusLine(_('SHA256'), shortSha256(item.sha256), item.sha256));

		services.appendChild(card);
	});

	boxEl.appendChild(services);

	var details = E('div', { 'class': 'rdu-card rdu-details' });
	details.appendChild(E('h3', {}, [_('Последняя проверка')]));
	details.appendChild(statusLine(_('Дата'), status.last_check_time));
	details.appendChild(statusLine(_('Последняя версия'), status.latest_version));
	if (status.arch)
		details.appendChild(statusLine(_('Сборка'), status.arch));
	details.appendChild(statusLine(_('Результат'), status.last_check_message));
	var lastTask = describeTask(status.last_task);
	if (lastTask)
		details.appendChild(statusLine(_('Последняя задача'), lastTask));
	if (status.package_version)
		details.appendChild(statusLine(_('Версия дополнения'), status.package_version));
	if (status.busy)
		details.appendChild(statusLine(_('Выполняется'),
			TASK_NAMES[status.busy_action] || _('задача обновления')));

	boxEl.appendChild(details);

	var actions = E('div', { 'class': 'rdu-actions' });
	actions.appendChild(makeButton(_('Проверить обновления'), 'check', 'btn rdu-btn-primary'));
	actions.appendChild(makeButton(updateButtonLabel(status), 'update', 'btn rdu-btn-primary cbi-button-action'));

	if (status.mismatch)
		boxEl.appendChild(E('p', { 'class': 'error' }, [
			_('Версии hbbs и hbbr различаются. Восстановите пару откатом на резервную копию или установите последнюю версию заново.')
		]));
	else if (status.present && !status.installed)
		boxEl.appendChild(E('p', { 'class': 'error' }, [
			_('Установка повреждена или неполная. Установите последнюю версию заново, откатитесь на резервную копию или удалите компоненты.')
		]));

	if (status.installed || status.present)
		actions.appendChild(makeButton(_('Удалить компоненты'), 'delete', 'btn rdu-btn-delete'));

	boxEl.appendChild(actions);
	container.appendChild(boxEl);
}

function renderBackups(container, result, installedVersion) {
	clearNode(container);

	if (!result || !result.success) {
		addText(container, 'p', 'error',
			result && result.output ? result.output : _('Не удалось получить резервные копии'));
		return;
	}

	var lines = splitLines(result.output);
	var boxEl = box(_('Резервные копии'));

	if (!lines.length) {
		addText(boxEl, 'p', 'rdu-muted', _('Резервных копий пока нет'));
		container.appendChild(boxEl);
		return;
	}

	var table = E('table', { 'class': 'table rdu-backup-table' });
	var head = E('tr', { 'class': 'tr' });

	[_('Версия'), _('SHA256 HBBS'), _('SHA256 HBBR'), _('Комментарий'), _('Действие')].forEach(function(label) {
		head.appendChild(E('th', { 'class': 'th' }, [label]));
	});

	table.appendChild(E('thead', {}, [head]));

	var body = E('tbody');

	lines.forEach(function(line) {
		var parts = line.split('|');

		if (parts.length < 3 || !validVersion(parts[0]))
			return;

		var row = E('tr', { 'class': 'tr' });

		row.appendChild(E('td', { 'class': 'td' }, [parts[0]]));
		row.appendChild(E('td', { 'class': 'td rdu-hash', 'title': parts[1] }, [shortSha256(parts[1])]));
		row.appendChild(E('td', { 'class': 'td rdu-hash', 'title': parts[2] }, [shortSha256(parts[2])]));
		row.appendChild(E('td', { 'class': 'td' }, [parts.slice(3).join('|') || '—']));

		var action = E('td', { 'class': 'td' });

		if (parts[0] === installedVersion)
			action.appendChild(E('span', { 'class': 'rdu-muted' }, [_('Установлена')]));
		else
			action.appendChild(makeButton(_('Откатить'), 'rollback',
				'btn', { 'data-version': parts[0] }));

		row.appendChild(action);
		body.appendChild(row);
	});

	table.appendChild(body);
	boxEl.appendChild(table);
	container.appendChild(boxEl);
}

return view.extend({
	load: function() {
		return Promise.all([
			callStatus().catch(function() { return null; }),
			callBackups().catch(function() { return null; }),
			callListLogs().catch(function() { return { success: true, output: '' }; })
		]).then(function(data) {
			var dates = data[2] && data[2].success ? splitLines(data[2].output) : [];
			var selected = dates.length ? dates[0] : formatDate(new Date());

			return callLog(selected).catch(function(err) {
				return { success: false, output: String(err) };
			}).then(function(log) {
				return [data[0], data[1], dates, selected, log];
			});
		});
	},

	render: function(data) {
		var status = data[0];
		var backups = data[1];
		var logDates = data[2];
		var selectedDate = data[3];
		var currentLog = data[4];
		var followLatest = true;
		var busy = false;

		var m = new form.Map('rustdesk-updater',
			_('RustDesk Server Updater'),
			_('Управление обновлениями RustDesk Server'));

		var s = m.section(form.NamedSection, 'main', 'updater');
		s.addremove = false;

		s.tab('status', _('Status'));
		s.tab('settings', _('Settings'));

		var o;

		o = s.taboption('status', form.DummyValue, '_status');
		o.rawhtml = true;
		o.default = '<div id="rdu-status"></div>';

		o = s.taboption('status', form.DummyValue, '_logs');
		o.rawhtml = true;
		o.default = '<div id="rdu-logs"></div>';

		o = s.taboption('settings', form.Flag, 'auto_install',
			_('Устанавливать автоматически'),
			_('Если включено, новая версия устанавливается при запуске по расписанию. Если выключено, по расписанию выполняется только проверка, а установка запускается вручную.'));
		o.default = '1';
		o.rmempty = false;

		o = s.taboption('settings', form.ListValue, 'frequency',
			_('Проверка по расписанию'));
		o.value('disabled', _('Отключено'));
		o.value('daily', _('Ежедневно'));
		o.value('weekly', _('Еженедельно'));
		o.default = 'daily';
		o.rmempty = false;

		o = s.taboption('settings', form.ListValue, 'hour',
			_('Час запуска'));
		for (var h = 0; h < 24; h++)
			o.value(String(h), String(h).padStart(2, '0') + ':00');
		o.default = '3';
		o.rmempty = false;
		o.depends('frequency', 'daily');
		o.depends('frequency', 'weekly');

		o = s.taboption('settings', form.ListValue, 'weekday',
			_('День недели'));
		[
			['1', _('Понедельник')],
			['2', _('Вторник')],
			['3', _('Среда')],
			['4', _('Четверг')],
			['5', _('Пятница')],
			['6', _('Суббота')],
			['7', _('Воскресенье')]
		].forEach(function(item) {
			o.value(item[0], item[1]);
		});
		o.default = '1';
		o.rmempty = false;
		o.depends('frequency', 'weekly');

		o = s.taboption('settings', form.Flag, 'debug',
			_('Подробный журнал (отладка)'),
			_('Записывает в журнал каждую команду задачи (строки с «+»). Включайте, чтобы разобраться в проблеме; журнал заметно вырастет.'));
		o.default = '0';
		o.rmempty = false;

		o = s.taboption('settings', form.DummyValue, '_backups');
		o.rawhtml = true;
		o.default = '<div id="rdu-backups-settings"></div>';

		return m.render().then(function(node) {
			node.insertBefore(E('link', {
				'rel': 'stylesheet',
				'href': L.resource('view/rustdesk-updater/segments.css')
			}), node.firstChild);

			var statusNode = node.querySelector('#rdu-status');
			var logsNode = node.querySelector('#rdu-logs');
			var backupsNode = node.querySelector('#rdu-backups-settings');

			function installedVersion() {
				return status && status.installed ? status.hbbs_version : null;
			}

			function setBusy(value) {
				busy = value;
				node.querySelectorAll('[data-rdu-action]').forEach(function(btn) {
					btn.disabled = value;
				});
			}

			function drawStatus() {
				if (statusNode)
					renderStatus(statusNode, status);
				if (busy)
					setBusy(true);
			}

			function drawBackups() {
				if (backupsNode)
					renderBackups(backupsNode, backups, installedVersion());
				if (busy)
					setBusy(true);
			}

			function drawLogs() {
				if (!logsNode)
					return;

				clearNode(logsNode);

				var boxEl = box(_('Журнал обновлений'));

				if (!logDates.length) {
					addText(boxEl, 'p', 'rdu-muted', _('Журналов пока нет'));
					logsNode.appendChild(boxEl);
					return;
				}

				var today = formatDate(new Date());
				var select = E('select', { 'class': 'rdu-log-select' });

				logDates.slice(0, 30).forEach(function(key) {
					var opt = E('option', { 'value': key }, [
						key === today ? _('Сегодня') : localDate(parseDate(key))
					]);
					if (key === selectedDate)
						opt.selected = true;
					select.appendChild(opt);
				});

				select.addEventListener('change', function() {
					selectedDate = select.value;
					followLatest = selectedDate === logDates[0];
					refreshLog();
				});

				var header = E('div', { 'class': 'rdu-log-header' }, [
					select,
					makeButton(_('Обновить'), 'refresh-logs', 'btn rdu-btn-primary')
				]);

				var output = E('pre', { 'class': 'rdu-log-output' });

				if (currentLog && currentLog.success && currentLog.output)
					fillLog(output, currentLog.output);
				else if (currentLog && currentLog.success)
					output.textContent = currentLog.message ||
						_('За эту дату журнал отсутствует');
				else if (currentLog)
					output.textContent = currentLog.output || _('Ошибка загрузки журнала');
				else
					output.textContent = _('Выберите дату для просмотра журнала');

				boxEl.appendChild(header);
				boxEl.appendChild(output);
				logsNode.appendChild(boxEl);

				output.scrollTop = output.scrollHeight;

				if (busy)
					setBusy(true);
			}

			function refreshLog() {
				return callListLogs().then(function(value) {
					logDates = value && value.success ? splitLines(value.output) : [];

					/* Новый день или первый журнал: переключаемся на свежий файл. */
					if (logDates.length && (followLatest || logDates.indexOf(selectedDate) < 0))
						selectedDate = logDates[0];

					return logDates.length ? callLog(selectedDate) : null;
				}).then(function(res) {
					currentLog = res;
					drawLogs();
				}).catch(function(err) {
					currentLog = { success: false, output: String(err) };
					drawLogs();
				});
			}

			function refreshAll() {
				return Promise.all([
					callStatus().then(function(value) { status = value; }).catch(function() {}),
					callBackups().then(function(value) { backups = value; }).catch(function() {})
				]).then(function() {
					drawStatus();
					drawBackups();
					return refreshLog();
				});
			}

			/*
			 * Опрашивает журнал и состояние, пока задача не закончится.
			 * token — метка запуска, которую вернул бэкенд: задача считается
			 * завершённой, когда её результат (last_task) появился в состоянии.
			 * Без метки (задачу запустил кто-то другой) ждём снятия блокировки.
			 */
			function waitForCompletion(onDone, token) {
				var startedAt = Date.now();
				var idleSince = null;

				function finished(current) {
					var task = current && current.last_task;

					if (token)
						return !!(task && task.token === token);

					return !current.busy;
				}

				function poll() {
					return refreshLog().then(function() {
						return callStatus();
					}).then(function(current) {
						var now = Date.now();

						if (current) {
							status = current;
							drawStatus();
						}

						if (current && finished(current))
							return refreshAll().then(function() {
								onDone(current.last_task);
							});

						if (now - startedAt >= POLL_TIMEOUT) {
							notify(_('Задача выполняется слишком долго. Проверьте журнал.'), 'error');
							return;
						}

						if (current && !current.busy) {
							if (idleSince == null)
								idleSince = now;
							else if (now - idleSince >= RESULT_GRACE) {
								notify(_('Задача завершилась, не записав результат (возможно, была прервана). Проверьте журнал.'), 'error');
								return refreshAll();
							}
						}
						else {
							idleSince = null;
						}

						return delay(POLL_INTERVAL).then(poll);
					}, function() {
						return delay(POLL_INTERVAL).then(poll);
					});
				}

				return delay(1000).then(poll);
			}

			function reportResult(task, successStates, successMessage) {
				var state = status ? status.last_check_status : null;
				var message = status && status.last_check_message;
				var code = task ? Number(task.exit_code) : 0;

				if (code !== 0)
					notify((message || _('Задача завершилась с ошибкой.')) + ' ' +
						_('(код %s, подробности в журнале)').format(task.exit_code), 'error');
				else if (successStates.indexOf(state) >= 0)
					notify(successMessage || message, 'info');
				else
					notify(message || _('Задача завершена. Проверьте журнал.'), 'info');
			}

			function runBackground(start, successStates, successMessage) {
				setBusy(true);
				followLatest = true;

				return Promise.resolve().then(start).then(function(result) {
					if (result && result.busy) {
						notify(result.output, 'error');
						/* Задачу уже выполняет кто-то другой — следим за ней. */
						return waitForCompletion(function() {});
					}

					if (!result || !result.success) {
						notify((result && result.output) || _('Не удалось запустить задачу'), 'error');
						return;
					}

					notify(result.output, 'info');

					return waitForCompletion(function(task) {
						reportResult(task, successStates, successMessage);
					}, result.token);
				}).catch(function(err) {
					notify(String(err), 'error');
				}).finally(function() {
					setBusy(false);
				});
			}

			drawStatus();
			drawBackups();
			drawLogs();

			node.addEventListener('click', function(ev) {
				var button = ev.target.closest('[data-rdu-action]');

				if (!button || !node.contains(button) || button.disabled)
					return;

				var action = button.getAttribute('data-rdu-action');

				if (action === 'refresh-logs') {
					button.disabled = true;
					refreshLog();
					return;
				}

				if (action === 'check') {
					setBusy(true);

					callAction('check').then(function(result) {
						if (result && result.busy) {
							notify(result.output, 'error');
							return waitForCompletion(function() {});
						}

						return refreshAll().then(function() {
							if (!result || !result.success) {
								notify((result && result.output) || _('Проверка обновлений не удалась'), 'error');
								return;
							}

							notify(status && status.last_check_message ?
								status.last_check_message : _('Проверка обновлений завершена'), 'info');
						});
					}).catch(function(err) {
						notify(String(err), 'error');
					}).finally(function() {
						setBusy(false);
					});

					return;
				}

				if (action === 'update') {
					var installed = installedVersion();
					var latest = status && validVersion(status.latest_version) ? status.latest_version : null;
					var mode = 'update';
					var question;

					if (!installed) {
						question = latest ?
							_('Установить RustDesk Server версии %s?').format(latest) :
							_('Установить последнюю версию RustDesk Server?');
					}
					else if (latest && installed === latest) {
						mode = 'reinstall';
						question = _('Версия %s уже установлена. Скачать и переустановить её заново?').format(installed);
					}
					else if (latest) {
						question = _('Обновить с версии %s на версию %s?').format(installed, latest);
					}
					else {
						question = _('Проверить и установить последнюю версию?');
					}

					if (!confirm(question))
						return;

					runBackground(function() {
						return callAction(mode);
					}, ['updated', 'reinstalled', 'up_to_date']);

					return;
				}

				if (action === 'delete') {
					if (!confirm(_('Удалить установленные компоненты hbbs и hbbr? Перед удалением будет создана резервная копия.')))
						return;

					runBackground(function() {
						return callAction('delete');
					}, ['deleted', 'not_installed']);

					return;
				}

				if (action === 'rollback') {
					var version = button.getAttribute('data-version');

					if (!validVersion(version) ||
					    !confirm(_('Запустить откат на версию %s?').format(version)))
						return;

					runBackground(function() {
						return callRollback(version);
					}, ['rolled_back', 'up_to_date'],
					_('Откат на версию %s завершён успешно').format(version));

					return;
				}
			});

			/* Если страницу открыли во время выполнения задачи — следим за ней. */
			if (status && status.busy) {
				setBusy(true);
				waitForCompletion(function() {}).finally(function() {
					setBusy(false);
				});
			}

			return node;
		});
	}
});
