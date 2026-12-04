# Отдельный стенд раннего завершения и уведомлений

Основной стенд `5173/8080/8545`, его `deployments/local.json` и том SQLite не используются. QA: сайт `http://127.0.0.1:25173`, API `28080`, RPC `28545`, собственный Compose project `greenlit-early-qa` и том `greenlit-early-qa_api-data`. Hardhat хранит цепочку в памяти: не перезапускайте его, если хотите сохранить эти QA-кампании.

В `deployments/` сохранены манифесты реально проверенного запуска. Они являются доказательством конкретной цепочки, а не восстановлением её состояния после остановки ноды. `bootstrap.mjs` отказывается заменять манифесты. Если QA уже работает, повторно запускайте проверки без bootstrap.

## Чистое воспроизведение

Из корня репозитория. Если QA-порты заняты предыдущим тестовым запуском, сначала остановите **только QA**: `docker compose -f docs/early-settlement-qa/compose.yml down`. Основной Compose не останавливайте. Для новых манифестов используйте пустую папку; сохранённые доказательства не удаляйте.

```bash
export QA_DEPLOYMENTS_DIR="$(mktemp -d /tmp/greenlit-early-manifests.XXXXXX)"
docker compose -f docs/early-settlement-qa/compose.yml build hardhat api frontend
docker compose -f docs/early-settlement-qa/compose.yml up -d --no-recreate hardhat
docker compose -f docs/early-settlement-qa/compose.yml run --rm \
  -v "$PWD/docs/early-settlement-qa:/qa" hardhat node /qa/bootstrap.mjs
docker compose -f docs/early-settlement-qa/compose.yml up -d api frontend
docker compose -f docs/early-settlement-qa/compose.yml run --rm --entrypoint pnpm \
  -v "$PWD/docs/early-settlement-qa:/qa" frontend --dir /qa install --frozen-lockfile
docker compose -f docs/early-settlement-qa/compose.yml run --rm browser /qa/check.mjs
```

Bootstrap разворачивает архивную v1 из `fixtures/greenlit-v1.json` и актуальную v2 из собранного артефакта. В QA `local.json` остаётся v1, `registry.json` добавляет v2. Сценарий не требует приватных ключей пользователя: использует публичные тестовые аккаунты Hardhat. Снимки и JSON-результаты записываются в эту папку.

`check.mjs` создаёт кампании, проводит транзакции и перематывает время **только QA**. Повторный запуск добавляет новые кампании. Архивный v1-артефакт сохранён до изменения Solidity; его исходная версия — GreenLit из базового коммита этого изменения. Новая v2 сохраняет прежние методы чтения.

Контрактные и Go-проверки:

```bash
docker compose -f docs/early-settlement-qa/compose.yml run --rm \
  -v "$PWD/contracts/test:/app/test:ro" hardhat pnpm test
docker compose -f docs/early-settlement-qa/compose.yml run --rm \
  -v "$PWD/contracts/scripts:/app/scripts:ro" -v "$PWD/contracts/test:/app/test:ro" hardhat pnpm typecheck
docker run --rm -v "$PWD/backend:/src" -v greenlit-go-mod:/go/pkg/mod \
  -v greenlit-go-build:/root/.cache/go-build -w /src golang:1.26-bookworm \
  sh -ec 'go test ./...; go vet ./...'
```

Образы содержат проверенный Solidity. При сетевом сбое загрузки списка solc повторите сборку с доступным интернетом; не подменяйте артефакт старым контрактом. В выполненном прогоне после такой ошибки использован ранее успешно собранный v2-образ и смонтированы актуальные тесты; совпадение Solidity в образе проверено отдельно.

## Восстановление без API

После основного браузерного сценария:

```bash
docker compose -f docs/early-settlement-qa/compose.yml run --rm browser /qa/recovery.mjs prepare
docker compose -f docs/early-settlement-qa/compose.yml stop api
docker compose -f docs/early-settlement-qa/compose.yml run --rm browser /qa/recovery.mjs offline
docker compose -f docs/early-settlement-qa/compose.yml up -d --no-deps api
docker compose -f docs/early-settlement-qa/compose.yml run --rm browser /qa/recovery.mjs verify
```

Во время остановки API подтверждаются дополнительные взносы, раннее закрытие и материал; окно заканчивается. После запуска сервер должен восстановить события с курсора и создать актуальное «Окно закончилось», сохранив прочитанность прежних записей. Просроченное «Скоро закончится» создавать нельзя.

## Выбор создания и финальная доступность

`CREATION_DEPLOYMENT_KEY` независим от `DEPLOYMENT_PATH`. Для QA ключ вычисляется по **вашему текущему** `early-v2.json`: `<chainId>-<address lowercase>-<blockHash lowercase>`. Экспортируйте его в `QA_CREATION_DEPLOYMENT_KEY`, затем:

```bash
docker compose -f docs/early-settlement-qa/compose.yml up -d --no-deps api
docker compose -f docs/early-settlement-qa/compose.yml run --rm browser /qa/accessibility.mjs
```

Теперь `/api/creation-deployment` и `?view=create` выбирают v2, а `/api/deployment` и старые `?campaign=1` по-прежнему выбирают v1. Без настройки для явного выбора версии откройте `?view=create&deployment=<ключ>`. В основном стенде параметр создания не выставлялся.

Для проверки RPC без потери QA-цепочки используйте `pause hardhat`, дождитесь ошибки индексатора (таймаут 40 секунд), затем **обязательно** `unpause hardhat` того же QA Compose. `stop/restart hardhat` для этого не подходит. После возобновления запустите `recovery.mjs verify`: ID и прочитанность должны сохраниться без дублей.

## Ручной прогон реального MetaMask

Автотест использует Chromium и тестовый EIP-1193 провайдер, **не расширение MetaMask**. Реальное расширение и Sepolia в этом прогоне не проверялись.

1. Используйте отдельный профиль браузера с MetaMask для QA. Добавьте RPC `http://127.0.0.1:28545`, chain ID `31337`, ETH. Основной RPC не редактируйте. Основная и QA-нода имеют одинаковый chain ID; принадлежность проверяется также хешем блока деплоя. Отдельный профиль помогает явно разделить эти сети в расширении.
2. Импортируйте публичные тестовые аккаунты из логов **QA** Hardhat. Откройте `25173`, выберите автора, войдите бесплатной подписью. В форме выберите +24 часа либо осознанно подтвердите 2222 год; создайте цель 0,10 ETH и этапы 40/60.
3. Два вкладчика вносят 0,06 ETH каждый. Проверьте, что сбор продолжается; посторонний адрес не может закрыть его досрочно. Автор читает последствия и подтверждает раннее закрытие. Отмените одну попытку в MetaMask, затем подтвердите другую; успех должен появиться только после квитанции.
4. Проверьте фактическую дату, срок материала + сутки, отсутствие новой поддержки и приглашения к взносу. Вкладчик получает постоянные уведомления и сверяет исходный и изменённый файлы локально.
5. Дождитесь полных демонстрационных 2 минут без перемотки. Любой адрес принимает этап; автор выводит 0,048 ETH отдельной транзакцией. Повторите для 0,072 ETH и верните залог 0,002 ETH до исходного дедлайна.
6. В другой кампании соберите 0,03/0,07 ETH: 30% не отменяет, второе возражение отменяет. Выполните оба возврата и проверьте суммы/транзакции после перезагрузки. Начисления предыдущих этапов не отзываются.
7. Прочитайте одну запись на одном устройстве, войдите тем же адресом на другом. Смените адрес/сеть с открытой панелью: прежние записи должны исчезнуть. Проверьте отказ подписи, нехватку ETH на газ, двойной клик, потерю RPC и старое уведомление после выполненного действия.
8. Проверьте экран 390 px, Tab/Enter/Escape, видимый фокус и счётчик с доступным названием. Ни прочитанность, ни открытие записи не должны вызвать кошелёк.

Sepolia требует отдельного одобренного деплоя, реального RPC и тестового ETH. Не направляйте в неё QA-скрипты с `evm_*`. Демонстрационные 2 минуты не подходят для обещания полноценной проверки людьми в публичном запуске.
