# Putting the login plugin into your Saleor

The plugin is a small Python package in `plugin/`. Saleor finds it by itself once it is installed next to Saleor
(through the `saleor.plugins` entry point), so Saleor's own code is not changed.

Build your Saleor image with the plugin added:

```dockerfile
FROM ghcr.io/saleor/saleor:<the version you run>
COPY plugin /plugins/saleor-sms-login
RUN pip install --no-cache-dir --no-deps /plugins/saleor-sms-login
```

Then, in the dashboard: **Configuration › Plugins › ورود با پیامک (SMS login)**

| Setting | What to put there |
| --- | --- |
| App address | Where Saleor reaches the SMS app, for example `https://sms.your-shop.ir` |
| Shared secret | Made with «ساختن رمز تازه» on the app's «ورود با پیامک» tab. It is shown once. |
| Email domain for new customers | Leave `sms-login.invalid` unless you have a reason. New customers get `m09…@` this domain. |
| Trusted proxies | How many proxies (nginx, a CDN) sit in front of Saleor and add to `X-Forwarded-For`. `0` if none. Never more than really exist, or a shopper can fake the address the per-IP limit counts. |

Switch it on. Making a new secret in the app stops logins until the new secret is saved here too.

## On this computer

The local Saleor runs in a container that other apps' relays live in, so the plugin was copied in rather than baked
into the image:

```bash
docker cp plugin saleor-saleor-1:/plugins/saleor-sms-login
docker exec saleor-saleor-1 pip install -q --no-deps -e /plugins/saleor-sms-login
touch ../saleor/saleor/plugins/__init__.py   # makes the running Saleor reload and find it
```

This copy is gone when the container is recreated. Run the three lines again then.

The plugin's tests run inside the container with Saleor's own test setup:

```bash
docker exec -w /app saleor-saleor-1 python -m pytest -c /app/pyproject.toml --rootdir=/plugins/saleor-sms-login --ds=saleor.tests.settings -n0 -p no:cacheprovider -q /plugins/saleor-sms-login/tests
```
