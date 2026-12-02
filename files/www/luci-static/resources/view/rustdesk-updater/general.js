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

var callDeleteComponents = rpc.declare({
	object: 'luci.rustdesk-updater',
	method: 'delete_components',
	expect: {}
});

var callReinstall = rpc.declare({
	object: 'luci.rustdesk-updater',
	method: 'reinstall',
	expect: {}
});

var callIsBusy = rpc.declare({
	object: 'luci.rustdesk-updater',
	method: 'is_busy',
	expect: {}
});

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
	}, 5000);

	el.addEventListener('click', function(ev) {
		ev.stopPropagation();
		if (el.parentNode)
			el.parentNode.removeChild(el);
		clearTimeout(timer);
	});

	return el;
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

	if (h.length <= 12)
		return h || '—';

	return h.slice(0, 6) + '...' + h.slice(-6);
}

function statusLine(label, value) {
	return E('div', { 'class': 'rdu-status-row' }, [
		E('span', { 'class': 'rdu-label' }, [label]),
		E('strong', {}, [String(value == null ? '—' : value)])
	]);
}

function box(title) {
	var b = E('div', { 'class': 'rdu-box' });
	var h = E('h3', {}, [title]);
	b.appendChild(h);
	return b;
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
		{ name: 'HBBS', version: status.hbbs_version, sha256: status.hbbs_sha256 },
		{ name: 'HBBR', version: status.hbbr_version, sha256: status.hbbr_sha256 }
	].forEach(function(item) {
		var card = E('div', { 'class': 'rdu-card' });

		card.appendChild(E('h3', {}, [item.name]));
		card.appendChild(statusLine(_('Версия'), item.version));
		card.appendChild(statusLine(_('SHA256'), shortSha256(item.sha256)));

		services.appendChild(card);
	});

	boxEl.appendChild(services);

	var details = E('div', { 'class': 'rdu-card rdu-details' });
	details.appendChild(E('h3', {}, [_('Последняя проверка')]));
	details.appendChild(statusLine(_('Дата'), status.last_check_time));
	details.appendChild(statusLine(_('Результат'), status.last_check_message));

	boxEl.appendChild(details);

	var actions = E('div', { 'class': 'rdu-actions' });
	actions.appendChild(makeButton(_('Проверить обновления'), 'check', 'btn rdu-btn-primary'));
	actions.appendChild(makeButton(_('Установить обновление'), 'update', 'btn rdu-btn-primary cbi-button-action'));
	actions.appendChild(makeButton(_('Удалить компоненты'), 'delete', 'btn rdu-btn-delete'));

	boxEl.appendChild(actions);

	container.appendChild(boxEl);
}

function renderBackups(container, result) {
	clearNode(container);

	if (!result || !result.success) {
		addText(container, 'p', 'error',
			result && result.output ? result.output : _('Не удалось получить резервные копии'));
		return;
	}

	var lines = String(result.output || '').trim().split(/\r?\n/).filter(Boolean);

	var boxEl = box(_('Резервные копии'));

	if (!lines.length) {
		addText(boxEl, 'p', 'rdu-muted', _('Резервных копий пока нет'));
		container.appendChild(boxEl);
		return;
	}

	var table = E('table', { 'class': 'table rdu-backup-table' });
	var head = E('tr', { 'class': 'tr' });

	['Версия', 'SHA256 HBBS', 'SHA256 HBBR', 'Комментарий', 'Действие'].forEach(function(label) {
		head.appendChild(E('th', { 'class': 'th' }, [label]));
	});

	table.appendChild(E('thead', {}, [head]));

	var body = E('tbody');

	lines.forEach(function(line) {
		var parts = line.split('|');

		if (parts.length < 4 || !/^\d+\.\d+\.\d+$/.test(parts[0]))
			return;

		var row = E('tr', { 'class': 'tr' });

		row.appendChild(E('td', { 'class': 'td' }, [parts[0]]));
		row.appendChild(E('td', { 'class': 'td rdu-hash' }, [shortSha256(parts[1])]));
		row.appendChild(E('td', { 'class': 'td rdu-hash' }, [shortSha256(parts[2])]));

		row.appendChild(E('td', { 'class': 'td' }, [parts[3] || '—']));

		var action = E('td', { 'class': 'td' });
		action.appendChild(makeButton(_('Откатить'), 'rollback',
			'btn', { 'data-version': parts[0] }));

		row.appendChild(action);
		body.appendChild(row);
	});

	table.appendChild(body);
	boxEl.appendChild(table);
	container.appendChild(boxEl);
}

function renderLogs(container, logDates, selectedDate, result) {
	clearNode(container);

	var boxEl = box(_('Журнал обновлений'));

	var header = E('div', { 'class': 'rdu-log-header' });

	var select = E('select', {
		'id': 'rdu-log-select',
		'class': 'rdu-log-select rdu-select-limited'
	});

	var btnRefresh = makeButton(_('Обновить'), 'refresh-logs', 'btn rdu-btn-primary');

	var today = formatDate(new Date());

	var limitedDates = logDates.slice(0, 14);

	limitedDates.forEach(function(dateKey) {
		var d = parseDate(dateKey);
		var label = dateKey === today ? _('Сегодня') : localDate(d);
		var opt = E('option', { 'value': dateKey }, [label]);
		if (dateKey === selectedDate)
			opt.selected = true;
		select.appendChild(opt);
	});

	if (!limitedDates.length) {
		addText(boxEl, 'p', 'rdu-muted', _('Журналов пока нет'));
		container.appendChild(boxEl);
		return;
	}

	header.appendChild(select);
	header.appendChild(btnRefresh);
	boxEl.appendChild(header);

	var output = E('pre', {
		'class': 'rdu-log-output',
		'id': 'rdu-log-output'
	});

	if (result && result.success) {
		output.textContent = result.output || result.message ||
			_('За эту дату журнал отсутствует');
	} else if (result && !result.success) {
		output.textContent = result.output || _('Ошибка загрузки журнала');
	} else {
		output.textContent = _('Выберите дату для просмотра журнала');
	}

	boxEl.appendChild(output);
	container.appendChild(boxEl);

	output.scrollTop = output.scrollHeight;
	output.scrollLeft = 0;

	btnRefresh.addEventListener('click', function() {
		btnRefresh.disabled = true;
		btnRefresh.classList.add('spinning');

		callListLogs().then(function(value) {
			var newDates = [];
			if (value && value.success && value.output) {
				newDates = String(value.output).trim().split(/\r?\n/).filter(Boolean);
			}
			renderLogs(container, newDates, selectedDate, currentLogResult);
			btnRefresh.disabled = false;
			btnRefresh.classList.remove('spinning');
		}).catch(function(err) {
			notify(String(err), 'error');
			btnRefresh.disabled = false;
			btnRefresh.classList.remove('spinning');
		});
	});

	select.addEventListener('change', function() {
		var dateKey = select.value;

		callLog(dateKey).then(function(result) {
			renderLogs(container, logDates, dateKey, result);
		}).catch(function(err) {
			renderLogs(container, logDates, dateKey, {
				success: false,
				output: String(err)
			});
		});
	});
}

var currentLogResult = null;

function setTerminalOutput(node, text) {
	if (!node)
		return;
	var existing = node.textContent || '';
	var line = existing ? (existing + '\n' + text) : text;
	node.textContent = line;
	node.scrollTop = node.scrollHeight;
}

function clearTerminalOutput(node) {
	if (!node)
		return;
	node.textContent = _('Выполняется действие...');
	node.scrollTop = node.scrollHeight;
}

return view.extend({
	load: function() {
		var today = formatDate(new Date());

		return callStatus().catch(function() { return null; }).then(function(status) {
			return callBackups().catch(function() { return null; }).then(function(backups) {
				return callListLogs().catch(function() {
					return { success: true, output: '' };
				}).then(function(logsResult) {
					var dates = [];
					if (logsResult && logsResult.success && logsResult.output) {
						dates = String(logsResult.output).trim().split(/\r?\n/).filter(Boolean);
					}

					var selectedDate = dates.length ? dates[0] : today;

					return callLog(selectedDate).then(function(logResult) {
						return [
							status,
							backups,
							{
								success: logsResult ? logsResult.success : true,
								output: logsResult ? logsResult.output : ''
							},
							logResult
						];
					});
				});
			});
		});
	},

	render: function(data) {
		var status = data[0];
		var backups = data[1];
		var logDatesResult = data[2];
		var currentLog = data[3];

		currentLogResult = currentLog;

		var logDates = [];
		if (logDatesResult && logDatesResult.success && logDatesResult.output) {
			logDates = String(logDatesResult.output).trim().split(/\r?\n/).filter(Boolean);
		}

		var selectedDate = logDates.length ? logDates[0] : formatDate(new Date());

		var m = new form.Map('rustdesk-updater',
			_('RustDesk Server Updater'),
			_('Управление обновлениями RustDesk Server'));

		var s = m.section(form.NamedSection, 'main', 'updater');
		s.addremove = false;

		s.tab('status', _('Status'));
		s.tab('settings', _('Settings'));
		s.tab('logs', _('Logs'));

		var o;

		// --- Status tab: состояние сервера + журнал ---
		o = s.taboption('status', form.DummyValue, '_status',
			_('Состояние сервера'));
		o.rawhtml = true;
		o.default = '<div id="rdu-status"></div>';

		o = s.taboption('status', form.DummyValue, '_logs',
			_('Журнал обновлений'));
		o.rawhtml = true;
		o.default = '<div id="rdu-logs"></div>';

		// --- Settings tab: автообновления + резервные копии ---
		o = s.taboption('settings', form.Flag, 'auto_install',
			_('Устанавливать автоматически'),
			_('Включает автоматическую установку новой версии при обновлении по расписанию или при проверке обновлений. В ином случае новая версия устанавливается вручную.'));
		o.default = '1';
		o.rmempty = false;

		o = s.taboption('settings', form.ListValue, 'frequency',
			_('Частота'));
		o.value('disabled', _('Отключено'));
		o.value('daily', _('Ежедневно'));
		o.value('weekly', _('Еженедельно'));
		o.default = 'daily';
		o.rmempty = false;
		o.htmlattr = { size: 4 };

		o = s.taboption('settings', form.ListValue, 'hour',
			_('Час запуска'));
		for (var h = 0; h < 24; h++)
			o.value(String(h), String(h).padStart(2, '0') + ':00');
		o.default = '3';
		o.rmempty = false;
		o.htmlattr = { size: 6, 'class': 'rdu-hour-select' };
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
		o.htmlattr = { size: 4 };
		o.depends('frequency', 'weekly');

		o = s.taboption('settings', form.DummyValue, '_backups',
			_('Резервные копии'));
		o.rawhtml = true;
		o.default = '<div id="rdu-backups-settings"></div>';

		return m.render().then(function(node) {
			node.insertBefore(E('link', {
				'rel': 'stylesheet',
				'href': L.resource('view/rustdesk-updater/segments.css')
			}), node.firstChild);

			var statusNode = node.querySelector('#rdu-status');
			var logsNode = node.querySelector('#rdu-logs');
			var backupsSettingsNode = node.querySelector('#rdu-backups-settings');

			if (statusNode)
				renderStatus(statusNode, status);

			if (logsNode)
				renderLogs(logsNode, logDates, selectedDate, currentLog);

			if (backupsSettingsNode)
				renderBackups(backupsSettingsNode, backups);

			var actionButtonsSelector = '[data-rdu-action]';

			function blockActions(blocked) {
				node.querySelectorAll(actionButtonsSelector).forEach(function(btn) {
					btn.disabled = blocked;
				});
				node.querySelectorAll(actionButtonsSelector + '.spinning').forEach(function(btn) {
					if (blocked) {
						btn.classList.add('spinning');
					} else {
						btn.classList.remove('spinning');
					}
				});
			}

			function refreshAllViews() {
				return callStatus().then(function(value) {
					status = value;
					if (statusNode)
						renderStatus(statusNode, status);
					return callBackups();
				}).then(function(value) {
					backups = value;
					if (backupsSettingsNode)
						renderBackups(backupsSettingsNode, backups);
					return callListLogs();
				}).then(function(value) {
					if (value && value.success && value.output) {
						logDates = String(value.output).trim().split(/\r?\n/).filter(Boolean);
					} else {
						logDates = [];
					}
					if (logsNode) {
						callLog(selectedDate).then(function(res) {
							currentLogResult = res;
							renderLogs(logsNode, logDates, selectedDate, res);
						}).catch(function() {});
					}
				});
			}

			function pollLogUntilDone(actionName, maxSeconds) {
				var startedAt = Date.now();
				var actionLabel = actionName === 'delete' ? _('Удаление') : (actionName === 'reinstall' ? _('Переустановка') : _('Установка'));

				notify(_('Выполняется ') + actionLabel + '. Журнал обновляется в реальном времени.', 'info');

				function poll() {
					if (Date.now() - startedAt >= maxSeconds * 1000) {
						notify(_('Время ожидания истекло. Проверьте журнал.'), 'error');
						blockActions(false);
						return;
					}

					return callListLogs().then(function(value) {
						if (value && value.success && value.output) {
							logDates = String(value.output).trim().split(/\r?\n/).filter(Boolean);
						} else {
							logDates = [];
						}
						if (logsNode) {
							callLog(selectedDate).then(function(res) {
								currentLogResult = res;
								renderLogs(logsNode, logDates, selectedDate, res);
							}).catch(function() {});
						}

						return new Promise(function(resolve) {
							setTimeout(resolve, 500);
						}).then(poll);
					}).catch(function(err) {
						notify(String(err), 'error');
						blockActions(false);
					});
				}

				return poll();
			}

			node.addEventListener('click', function(ev) {
				var button = ev.target.closest('[data-rdu-action]');

				if (!button || !node.contains(button))
					return;

				var action = button.getAttribute('data-rdu-action');

				if (action === 'refresh-logs') {
					return;
				}

				if (action === 'check') {
					blockActions(true);

					callIsBusy().then(function(busyResult) {
						if (busyResult && busyResult.busy) {
							notify(_('Обновление или откат уже выполняется'), 'error');
							blockActions(false);
							return null;
						}
						return callAction(action).then(function(result) {
						if (!result || !result.success) {
							notify(_('Проверка обновлений не удалась'), 'error');
							blockActions(false);
							return;
						}

						return refreshAllViews().then(function() {
							if (status && status.last_check_status === 'up_to_date') {
								notify(_('Версия актуальна. Текущая версия установлена последней.'), 'info');
							} else {
								notify(_('Проверка обновлений завершена'), 'info');
							}
							blockActions(false);
						});
					}).catch(function(err) {
						notify(String(err), 'error');
						blockActions(false);
					});
					});

					return;
				}

				if (action === 'update' || action === 'delete') {
					var confirmMsg = '';

					if (action === 'delete') {
						confirmMsg = _('Удалить установленные компоненты hbbs и hbbr? Резервная копия будет создана перед удалением.');
					} else {
						var installedVersion = status ? status.hbbs_version : null;
						var latestVersion = status ? status.latest_version : null;

						var versionsKnown = installedVersion && latestVersion &&
							String(installedVersion) !== 'не найден' &&
							String(installedVersion) !== 'неизвестно' &&
							String(installedVersion) !== 'ошибка получения версии' &&
							String(latestVersion) !== '—' &&
							String(latestVersion) !== '' &&
							String(latestVersion) !== 'undefined';

						if (versionsKnown && String(installedVersion) === String(latestVersion)) {
							// Актуальная версия уже установлена - переустановка
							if (!confirm(_('Версия актуальна. Переустановить текущую версию?'))) {
								blockActions(false);
								return;
							}

							blockActions(true);
							callReinstall().then(function(result) {
								notify(
									(result && result.success) ?
										_('Переустановка запущена') :
										(result && result.output) || _('Переустановка не удалась'),
										(result && result.success) ? 'info' : 'error'
								);
								return pollLogUntilDone('reinstall', 300);
							}).catch(function(err) {
								notify(String(err), 'error');
								blockActions(false);
							});
							return;
						}

						if (versionsKnown) {
							confirmMsg = _('Обновить с версии ') + installedVersion +
								_(' на версию ') + latestVersion + _('?');
						} else {
							confirmMsg = _('Установить версию ') + latestVersion + _('?');
						}
					}

					if (confirmMsg && !confirm(confirmMsg)) {
						blockActions(false);
						return;
					}

					blockActions(true);

					// Начинаем опрос журнала до завершения действия
					var actionPromise;
					if (action === 'update') {
						actionPromise = callIsBusy().then(function(busyResult) {
							if (busyResult && busyResult.busy) {
								notify(_('Обновление или откат уже выполняется'), 'error');
								blockActions(false);
								return null;
							}
							return callAction(action);
						});
					} else {
						actionPromise = callIsBusy().then(function(busyResult) {
							if (busyResult && busyResult.busy) {
								notify(_('Обновление или откат уже выполняется'), 'error');
								blockActions(false);
								return null;
							}
							return callDeleteComponents();
						});
					}

					actionPromise.then(function(result) {
						if (!result) {
							blockActions(false);
							return null;
						}
						notify(
							action === 'update'
								? (result && result.success ? _('Обновление запущено') : _('Не удалось запустить обновление'))
								: (result && result.success ? _('Удаление компонентов запущено') : _('Не удалось запустить удаление')),
							(result && result.success) ? 'info' : 'error'
						);
						return pollLogUntilDone(action, 300);
					}).catch(function(err) {
						notify(String(err), 'error');
						blockActions(false);
					});

					return;
				}

				if (action === 'rollback') {
					var version = button.getAttribute('data-version');

					if (!confirm(_('Запустить откат на версию ') + version + '?'))
						return;

					blockActions(true);
					button.disabled = true;

					function delay(ms) {
						return new Promise(function(resolve) {
							setTimeout(resolve, ms);
						});
					}

					function refreshRollbackViews(current) {
						status = current;

						if (statusNode)
							renderStatus(statusNode, status);

						return callBackups().then(function(value) {
							backups = value;

							if (backupsSettingsNode)
								renderBackups(backupsSettingsNode, backups);
						}).catch(function(err) {
							if (backupsSettingsNode)
								renderBackups(backupsSettingsNode, null);

							notify(_('Не удалось обновить список резервных копий: ') +
								String(err), 'error');
						});
					}

					callStatus().then(function(before) {
						if (!before)
							throw new Error(_('Не удалось получить исходное состояние'));

						var beforeState = JSON.stringify([
							before.last_check_time,
							before.last_check_status,
							before.last_check_message
						]);

						return callIsBusy().then(function(busyResult) {
							if (busyResult && busyResult.busy) {
								notify(_('Обновление или откат уже выполняется'), 'error');
								blockActions(false);
								return null;
							}
							return callRollback(version);
						}).then(function(result) {
							if (!result || !result.success) {
								notify(result && result.output ?
									result.output : _('Не удалось запустить откат'), 'error');
								return;
							}

							notify(result.output || _('Откат запущен'), 'info');

							var startedAt = Date.now();

							function pollRollback() {
								if (Date.now() - startedAt >= 120000) {
									return callStatus().then(function(current) {
										return refreshRollbackViews(current);
									}).then(function() {
										notify(
											_('Время ожидания отката истекло. Проверьте состояние сервера и журнал.'),
											'error'
										);
									}).catch(function(err) {
										notify(_('Не удалось проверить результат отката: ') +
											String(err), 'error');
									});
								}

								return callStatus().then(function(current) {
									var currentState = JSON.stringify([
										current.last_check_time,
										current.last_check_status,
										current.last_check_message
									]);

									if (currentState === beforeState ||
											current.last_check_status === 'rolling_back') {
										return delay(2000).then(pollRollback);
									}

									var state = current.last_check_status;

									if (['rolled_back', 'error', 'up_to_date'].indexOf(state) < 0)
										return delay(2000).then(pollRollback);

									return refreshRollbackViews(current).then(function() {
										var success =
											(state === 'rolled_back' || state === 'up_to_date') &&
											current.hbbs_version === version &&
											current.hbbr_version === version &&
											current.running;

										if (success) {
											notify(_('Откат на версию ') + version +
												_(' завершён успешно'), 'info');
										} else {
											notify(
												current.last_check_message ||
												_('Откат завершился, но проверка версии или процессов не пройдена'),
												'error'
											);
										}
									});
								}).catch(function() {
									return delay(2000).then(pollRollback);
								});
							}

							return delay(1000).then(pollRollback);
						});
					}).catch(function(err) {
						notify(String(err), 'error');
					}).finally(function() {
						blockActions(false);
						button.disabled = false;
					});

					return;
				}
			});

			return node;
		});
	}
});
