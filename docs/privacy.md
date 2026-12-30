# Privacy and data scrubbing

CoreWatch is built so that credentials and personal data do not reach your transports by accident.

## What is scrubbed

Before an event is sent, `message`, `exception`, `context`, `user`, `extra`, `tags` and `breadcrumbs` (including the Redux state) are scrubbed in two ways. Masked values become `"[Filtered]"`.

**By key.** The value of a sensitive key is masked whatever it holds. Keys are compared in lower case, without accents or separators (`X-Api-Key` = `apikey`), and a key is sensitive when it **contains** any entry of the deny list:

- credentials: `password`, `passwd`, `pwd`, `passcode`, `passphrase`, `contrasena`, `secret`, `token`, `access_token`, `refresh_token`, `authorization`, `auth`, `apikey`, `api_key`, `privatekey`, `accesskey`, `encryptionkey`, `credential`, `signature`, `csrf`, `bearer`, `jwt`, `session`, `cookie`;
- cards and accounts: `card`, `cardnumber`, `creditcard`, `tarjeta`, `cvv`, `cvc`, `codigoseguridad`, `codigoverificacion`, `clabe`, `cuentabeneficiario`, `cuentaordenante`, `accountnumber`, `numerocuenta`, `numerodecuenta`;
- people: `email`, `correo`, `phone`, `telefono`, `celular`, `ssn`, `curp`, `rfc`, `fullname`, `firstname`, `lastname`, `surname`, `nombrecompleto`, `nombretitular`, `nombrebeneficiario`, `nombreordenante`, `nombrecliente`, `apellido`, `birthdate`, `dateofbirth`, `nacimiento`, `domicilio`.

`pin`, `nip`, `otp`, `cvv`, `cvc` and `iban` match as a whole word of the key (`nuevoNip`, `otp_code`, but not `shipping`). Other words are masked only as the whole key: `pan`, `iv`, `aes`, `clave`, card expiration fields, `address`, `street`, `direccion`, `calle`, `titular`.

**By content.** These are masked anywhere in a text: card numbers, CLABE and other numbers of 13 digits or more, CURP, RFC, e-mail addresses, phone numbers, JWTs, `Bearer` values and `password=...`-like assignments. Numbers of 15 digits or more are masked too. JSON and form bodies inside a string are filtered by key.

A phone number without country code is 10 digits, together (`5512345678`) or grouped (`55 1234 5678`, `(55) 1234-5678`). An order number or id of 10 digits looks the same, so it is masked too. These are kept: numbers that start with 0 or 1 (such as timestamps in seconds), decimals, amounts with `$` and build numbers that start with a date (`2026122901`). Number values, as in `{ order: 7000123456 }`, are kept as well: send ids that way when you need them.

Masked text also changes how issues are grouped, because the message and the exception value take part in it. After you upgrade from 0.3.0, some known issues appear once as new.

**URLs** lose their credentials, query string and fragment. The route of a hash router (`#/clients`) is kept. Files embedded in a URL (`data:`) are replaced by `data:[omitted]`.

Scrubbing also:

- cuts circular references (`"[Circular]"`), nesting deeper than 6 levels (`"[MaxDepth]"`), texts over 8,192 characters and JSON strings over 32 KB;
- keeps at most 100 items per array and 10,000 objects per field;
- never mutates your objects (it works on a copy).

## What is not scrubbed

- `user.id` and `user.username`: they are how your app chose to identify the user. Do not put an e-mail or a CURP there if you do not want it stored.
- Names, amounts and other personal data in free text, or under keys that do not match (`name`, for example).
- `project`, `release`, `environment`, `level` and `mechanism`.

Clicks are recorded with the element's tag, `id` and classes, never its visible text. Digits in those names become `*`, so a PIN pad does not spell out what is typed. To give an element a readable name, add `data-corewatch="Pay"` to it or to a parent.

Use `beforeSend` for anything specific to your app. It receives the scrubbed event, and what it returns is scrubbed again:

```js
init({
  beforeSend(event) {
    delete event.extra['redux.state'];
    return event;
  },
});
```

## Customizing the deny list

```js
import { init, DEFAULT_DENY_KEYS } from '@dynamicore/corewatch';

init({ denyKeys: [...DEFAULT_DENY_KEYS, 'nss', 'birthdate'] });
```

Matching is by substring, so it can over-match: `auth` also masks `author`, and `session` masks `sessionCount`. Rename those keys or remove the entry if that matters for you. Content rules and whole-key words always apply.

To turn all scrubbing off (not recommended), set `sanitize: false`.

## Identifying users

Send a stable, non-personal identifier when you can:

```js
setUser({ id: user.id, role: user.role }); // good
setUser({ id: user.id, email: user.email }); // email is scrubbed anyway
```

Call `setUser(null)` on sign-out. When the user changes, the breadcrumbs are cleared, with the tags and extra data set since the previous sign-in, and the HTTP transport drops what it could not send for the previous user.
