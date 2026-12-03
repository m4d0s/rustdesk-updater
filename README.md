# Rustdesk Updater (RustDesk Server in OpenWrt)
Удобная утилита c LuCI-интерфейсом для подтягивания hbbr и hbbs для rustdesk-server на OpenWrt.
Идёт как дополнение к пакету `luci-app-rustdesk-server` для контроля актуальности файлов и автоматического обновления.

## Проект на стадии альфа-тестирования!
Могут быть неточности, баги или некорректное отображение интерфейса, все нужные исправления отправляйте в Issues или Pull Requests, если есть уже готовые наработки.
Проверяется на OpenWrt 25.12, роутере Cudy TR3000 256mb v1.

### AI Generated
Создано с помощью ChatGPT и Claude, проверено человеком.

## Возможности

- проверка последнего релиза [rustdesk-server](https://github.com/rustdesk/rustdesk-server) и сверка SHA256 архива;
- сборка выбирается по архитектуре роутера (`aarch64` → `arm64v8`, `armv7` → `armv7`, `x86_64` → `amd64`, `i386`);
  при необходимости её можно задать вручную: `uci set rustdesk-updater.main.arch=arm64v8 && uci commit`;
- обновление, переустановка и первая установка hbbs/hbbr с автоматическим откатом при неудачном запуске;
- проверенные резервные копии (хранятся 3 последние версии, включая установленную) и откат на любую из них;
- проверка по расписанию; автоматическая установка включается отдельно;
- единый журнал по дням (хранятся 30 последних файлов) в `/opt/rustdesk-updater/logs`:
  в него пишут все части дополнения — проверка, установка, переустановка, откат,
  удаление, запуски по расписанию, изменения расписания, запросы из LuCI и
  установка пакета; каждая задача отмечается строками «Запуск» и «Завершено» с кодом
  завершения, в журнал попадает вывод `curl` и команд службы; настройка
  «Подробный журнал (отладка)» добавляет трассировку каждой команды
  (`uci set rustdesk-updater.main.debug=1 && uci commit`);
- задача, которая зависла дольше отведённого времени (18 минут для загрузки,
  5 минут для остальных), прерывается с ошибкой в журнале.

## Установка

Готовые пакеты — на странице [Releases](https://github.com/m4d0s/rustdesk-updater/releases):

- OpenWrt 25.12 и новее: `apk add --allow-untrusted luci-app-rustdesk-updater-*.apk`
- OpenWrt 24.10: `opkg install luci-app-rustdesk-updater-*.ipk`

Пакеты не подписаны. Зависимости (`curl`, `ca-bundle`, `jq`, `unzip`, `rpcd-mod-ucode`, `ucode-mod-fs`) ставятся автоматически.

## Тесты

`tests/e2e/run.sh` запускает OpenWrt (образ `openwrt/rootfs`) в Docker, ставит
дополнение с поддельными hbbs/hbbr и релизами GitHub, прогоняет все действия
через ubus и нажимает все кнопки страницы LuCI в браузере (Playwright).
В CI это делается для OpenWrt 24.10 и 25.12.

## Сборка вручную / OpenWrt SDK

Пакет архитектурно-независимый (`PKGARCH:=all`), поэтому подойдёт SDK любой платформы нужной версии OpenWrt.

```sh
git clone https://github.com/m4d0s/rustdesk-updater package/luci-app-rustdesk-updater
./scripts/feeds update -a && ./scripts/feeds install -a
make defconfig
make package/luci-app-rustdesk-updater/compile V=s
```

Готовый пакет появится в `bin/packages/*/`.

## Автоматическая сборка и релизы

GitHub Actions (`.github/workflows/build.yml`) на каждый push и pull request проверяет скрипты
(ShellCheck, синтаксис JS/JSON, наличие записи в `CHANGELOG.md`) и собирает `.apk` (OpenWrt 25.12)
и `.ipk` (OpenWrt 24.10) через официальный SDK.

Как выпустить релиз:

1. Поднять `PKG_VERSION` (или `PKG_RELEASE`) в `Makefile`.
2. Добавить в `CHANGELOG.md` раздел `## v<версия>` — он станет описанием релиза.
3. Смержить в `main`. Workflow сам создаст тег `v<версия>` и опубликует релиз с пакетами,
   `SHA256SUMS`, описанием и списком вошедших pull request.

Push в `main` без смены версии релиз не создаёт. Тег `v*`, запушенный вручную, тоже публикует релиз
(тег должен совпадать с версией в `Makefile`).

Предрелиз из любой ветки: Actions → Build packages → **Run workflow**, выбрать ветку, оставить
галочку «prerelease». Получится предрелиз `v<версия>-pre.<номер запуска>`.
