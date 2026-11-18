# Аккаунты и сессии Creamly

Express вызывает `creamly.register_buyer` для регистрации и использует отдельное подключение PostgreSQL для сессий в `creamly.sessions`. При регистрации проверяются имя, email, пароль от 8 символов до 72 байт и повтор пароля. Пароль хешируется bcrypt с cost 12. Успешная регистрация создаёт аккаунт покупателя. Вход выполняется отдельным запросом.

При входе обновляются идентификатор сессии и токен CSRF. Сессия содержит идентификатор пользователя, а защищённые маршруты проверяют учётную запись и роль по данным PostgreSQL. По умолчанию сессия действует 24 часа с момента входа. Cookie содержит `HttpOnly` и `SameSite=Lax`. При `APP_ORIGIN` с HTTPS включается `Secure`. В таком режиме Express рассчитан на TLS-прокси на том же компьютере.

| Маршрут | Ожидаемый результат |
|---|---|
| `GET /api/auth/csrf` | `200`, токен в поле `csrfToken` и cookie новой сессии при первом запросе. |
| `POST /api/auth/register` | `201` с идентификатором покупателя. `400` при ошибках полей, `409` при повторном email. |
| `POST /api/auth/login` | `200` с пользователем и новым `csrfToken`. `401` при неверных учётных данных. |
| `GET /api/auth/me` | `200` с текущим пользователем или `401` без действующей сессии. |
| `POST /api/auth/logout` | `204`, сессия удалена и cookie очищена. |
| `GET /api/admin/access` | `204` для администратора, `403` для покупателя, `401` для гостя. |

Для POST-запросов нужны cookie сессии и заголовки `Origin` и `X-CSRF-Token`. После входа используйте новый токен из ответа. Ошибки API возвращаются в объекте `error` с `code`, `message` и, для ошибок формы, `fields`.

## Ручная проверка в PowerShell 7

В папке проекта выполните `npm.cmd ci`. Если локальная БД ещё не подготовлена, выполните `pwsh -NoProfile -File .\database\local.ps1 -Action Setup`. Для уже подготовленной БД выполните ту же команду с `-Action Start`, чтобы обновить локальный файл окружения. Запустите Express в отдельном терминале командой `npm.cmd run dev:server`.

### Регистрация, вход и выход покупателя

```powershell
$creamlyApi = 'http://127.0.0.1:3000/api'
(Invoke-WebRequest "$creamlyApi/auth/me" -SkipHttpErrorCheck).StatusCode # 401
$creamlyCsrf = Invoke-RestMethod "$creamlyApi/auth/csrf" -SessionVariable creamlyBuyerSession
$creamlyHeaders = @{
    Origin = 'http://127.0.0.1:5173'
    'X-CSRF-Token' = $creamlyCsrf.csrfToken
}
$creamlyEmail = "creamly-check-$(Get-Date -Format yyyyMMddHHmmssfff)@example.test"
$creamlyPassword = Read-Host 'Пароль для тестового покупателя, от 8 символов' -MaskInput
$creamlyRegistration = @{
    name = 'Тестовый покупатель'
    email = $creamlyEmail.ToUpperInvariant()
    password = $creamlyPassword
    confirmPassword = $creamlyPassword
} | ConvertTo-Json
$creamlyPost = @{
    Method = 'Post'
    WebSession = $creamlyBuyerSession
    Headers = $creamlyHeaders
    ContentType = 'application/json; charset=utf-8'
    SkipHttpErrorCheck = $true
}

(Invoke-WebRequest "$creamlyApi/auth/register" @creamlyPost -Body $creamlyRegistration).StatusCode # 201
(Invoke-WebRequest "$creamlyApi/auth/register" @creamlyPost -Body $creamlyRegistration).StatusCode # 409
$creamlyLoginBody = @{ email = $creamlyEmail; password = $creamlyPassword } | ConvertTo-Json
$creamlyLogin = Invoke-RestMethod "$creamlyApi/auth/login" @creamlyPost -Body $creamlyLoginBody
$creamlyHeaders['X-CSRF-Token'] = $creamlyLogin.csrfToken
(Invoke-RestMethod "$creamlyApi/auth/me" -WebSession $creamlyBuyerSession).user
(Invoke-WebRequest "$creamlyApi/admin/access" -WebSession $creamlyBuyerSession -SkipHttpErrorCheck).StatusCode # 403
```

В данных пользователя ожидаются нормализованный email и роль `buyer`. Перезапустите Express и повторите `GET /api/auth/me` с тем же `WebSession`: пользователь должен остаться авторизованным.

```powershell
(Invoke-WebRequest "$creamlyApi/auth/logout" @creamlyPost).StatusCode # 204
(Invoke-WebRequest "$creamlyApi/auth/me" -WebSession $creamlyBuyerSession -SkipHttpErrorCheck).StatusCode # 401
```

Для проверки защиты повторите запрос входа с новой сессией без заголовка `X-CSRF-Token` или с `Origin`, отличным от адреса Creamly. Ожидается `403`. Для проверки неправильного пароля получите новый CSRF-токен и отправьте корректно заполненную форму с неверным паролем. Ожидается `401`.

Для проверки полей замените `confirmPassword` в запросе регистрации на другое значение или передайте пароль, превышающий 72 байта в UTF‑8. Ожидается `400` с ошибкой соответствующего поля.

### Доступ администратора

Войдите через `POST /api/auth/login` в отдельной сессии с адресом `admin@example.test` и паролем `demo_admin` из `.local/postgres-55432/credentials.json`. Для этой сессии сначала получите CSRF-токен, как в примере выше. `GET /api/auth/me` должен вернуть роль `admin`, а `GET /api/admin/access` — `204`.

Для ручной проверки срока сессии запустите Express с `$env:SESSION_TTL_SECONDS = '15'`, выполните вход и проверьте `GET /api/auth/me` сразу и через 16 секунд. Ожидаются `200` и затем `401`. После проверки остановите Express и удалите временную переменную командой `Remove-Item Env:SESSION_TTL_SECONDS`.

## Результаты проверки этапа

Проверка выполнена 17 декабря 2026 года на PostgreSQL 18.3 и Node.js 22.14.

| Сценарий | Фактический результат |
|---|---|
| Регистрация и валидация | При двух одновременных запросах с одним email получены `201` и `409`. В базе сохранились нормализованный email, роль `buyer` и bcrypt-хеш. Некорректный JSON, несовпадение паролей и превышение 72 байт отклонены. |
| CSRF и Origin | Запросы без действующего токена, без cookie или с чужим Origin вернули `403`. Токен гостевой сессии перестал действовать после входа. |
| Вход, выход и сессия | Неверный пароль и неизвестный email дали одинаковый ответ `401`. При входе обновился идентификатор, сессия сохранилась в PostgreSQL и пережила перезапуск Express. После выхода прежняя cookie больше не даёт доступ. |
| Роли | Для административного маршрута гость получил `401`, покупатель — `403`, администратор — `204`. Изменение роли в БД вступило в силу при следующем запросе. Удалённая учётная запись потеряла доступ. |
| Срок и параметры cookie | После истечения срока защищённый маршрут вернул `401`. При проверке режима HTTPS через доверенный локальный прокси cookie содержала атрибут `Secure`. |
| Связь со средой первого этапа | Запуск на БД порта 55432 с новым локальным конфигом прошёл. Вход и истечение сессии проверены через прокси Vite. Клиентская сборка завершилась успешно. |
