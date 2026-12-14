const status = document.querySelector("#usage-status");
const refresh = document.querySelector("#refresh");
const grid = document.querySelector("#usage-grid");
const numbers = new Intl.NumberFormat();
const dates = new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "short", timeZone: "UTC" });

function formatNumber(value) {
  return Number.isFinite(value) ? numbers.format(value) : "—";
}

async function loadUsage() {
  refresh.disabled = true;
  status.textContent = "Loading usage…";
  try {
    const response = await fetch("/api/usage", { cache: "no-store" });
    if (!response.ok) throw new Error("Usage request failed");
    const data = await response.json();
    const renewal = Date.parse(data.credits?.renews_at);
    const fields = {
      available: formatNumber(data.available_credits),
      used: formatNumber(data.credits?.used),
      remaining: formatNumber(data.credits?.remaining),
      balance: formatNumber(data.credit_balance),
      active: `${formatNumber(data.active_sessions)} / ${formatNumber(data.limits?.concurrent_sessions)}`,
      daily: formatNumber(data.limits?.daily_credits),
      hourly: formatNumber(data.limits?.hourly_conversations),
      keys: formatNumber(data.limits?.api_keys),
      renews: Number.isFinite(renewal) ? dates.format(renewal) : "—",
    };
    for (const [id, value] of Object.entries(fields)) document.getElementById(id).textContent = value;
    grid.hidden = false;
    status.textContent = "Usage is up to date.";
  } catch {
    grid.hidden = true;
    status.textContent = "Couldn’t load usage. Check owner access and try again.";
  } finally {
    refresh.disabled = false;
  }
}

refresh.addEventListener("click", loadUsage);
void loadUsage();
