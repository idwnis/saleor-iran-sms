/**
 * Prepares a LOCAL Saleor for trying the SMS app: installs it, chooses the fake panel, adds one staff number,
 * makes a login secret and, when the SMS login plugin is installed in Saleor, switches it on with that secret.
 * Uses the demo administrator of Saleor's own sample data. Safe to run again. Needs TEST_LOGIN=true.
 */
const API = process.env.SALEOR_API_URL ?? "";
const APP_URL = process.env.APP_URL ?? "";
if (new URL(API).hostname !== "localhost") throw new Error("This script only works with a Saleor on localhost.");
if (process.env.TEST_LOGIN !== "true") throw new Error("Set TEST_LOGIN=true: the demo uses the fake panel.");

let token = "";
async function saleor(query: string, variables: object = {}): Promise<any> {
  const response = await fetch(API, {
    method: "POST",
    headers: { "Content-Type": "application/json", ...(token && { Authorization: `Bearer ${token}` }) },
    body: JSON.stringify({ query, variables }),
  });
  const { data, errors } = (await response.json()) as any;
  if (errors) throw new Error(errors[0].message);
  for (const [name, answer] of Object.entries<any>(data)) {
    if (answer?.errors?.length) throw new Error(`${name}: ${JSON.stringify(answer.errors)}`);
  }
  return data;
}

const email = process.env.DEMO_EMAIL ?? "admin@example.com";
const password = process.env.DEMO_PASSWORD ?? "admin";
token = (
  await saleor(`mutation($email: String!, $password: String!) { tokenCreate(email: $email, password: $password) { token errors { message } } }`, {
    email,
    password,
  })
).tokenCreate.token;

/* ---------- installing the app ---------- */

const findApp = async () =>
  (await saleor(`{ apps(first: 50) { edges { node { id identifier } } } }`)).apps.edges
    .map(({ node }: any) => node)
    .find(({ identifier }: any) => identifier === "saleor.iran-sms");

if (await findApp()) console.log("The app is already installed.");
else {
  const { appsInstallations: old } = await saleor(`{ appsInstallations { id status manifestUrl } }`);
  for (const { id } of old.filter((one: any) => one.status === "FAILED" && one.manifestUrl.startsWith(APP_URL))) {
    await saleor(`mutation($id: ID!) { appDeleteFailedInstallation(id: $id) { errors { message } } }`, { id });
  }
  await saleor(
    `mutation($input: AppInstallInput!) { appInstall(input: $input) { appInstallation { id status } errors { field message code } } }`,
    { input: { appName: "پیامک‌های فروشگاه", manifestUrl: `${APP_URL}/api/manifest`, permissions: ["MANAGE_ORDERS"] } },
  );
  for (let i = 0; i < 30 && !(await findApp()); i++) await new Promise((resolve) => setTimeout(resolve, 1000));
  if (!(await findApp())) throw new Error("The app did not install. Is the relay to port 8012 running inside the Saleor container?");
  console.log("Installed the app.");
}

/* ---------- settings, through the app's own page API ---------- */

const app = await findApp();
const { app: withToken } = await saleor(`query($id: ID!) { app(id: $id) { accessToken } }`, { id: app.id });
const asStaff = { Authorization: `Bearer ${withToken.accessToken}`, "Content-Type": "application/json" };
const put = async (body: object) => {
  const response = await fetch(`${APP_URL}/api/settings`, { method: "PUT", headers: asStaff, body: JSON.stringify(body) });
  if (!response.ok) throw new Error(`Settings: ${response.status} ${await response.text()}`);
};
await put({ shopName: "موبایل دنا", mainPanel: "fake", staff: [{ name: "مدیر فروشگاه", mobile: "09350000001" }] });
const { secret } = (await (await fetch(`${APP_URL}/api/settings/login-secret`, { method: "POST", headers: asStaff })).json()) as any;
await put({ login: { enabled: true } });
console.log("Chose the fake panel, added a staff number and switched login on.");

/* ---------- the login plugin in Saleor, if it is there ---------- */

const { plugin } = await saleor(`{ plugin(id: "idwnis.sms-login") { id } }`).catch(() => ({ plugin: null }));
if (!plugin) console.log("The SMS login plugin is not installed in Saleor; see docs/plugin-image.md.");
else {
  await saleor(
    `mutation($input: PluginUpdateInput!) { pluginUpdate(id: "idwnis.sms-login", input: $input) { errors { field message } } }`,
    {
      input: {
        active: true,
        configuration: [
          // Saleor reaches this app through the relay on its own localhost.
          { name: "app_url", value: APP_URL },
          { name: "shared_secret", value: secret },
        ],
      },
    },
  );
  console.log("Switched the SMS login plugin on with a new shared secret.");
}
