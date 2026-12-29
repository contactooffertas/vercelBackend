// Solo enlaces HTTPS externos. No se aceptan credenciales incrustadas ni destinos locales.
function isSafeHttpsUrl(value) {
  try {
    if (typeof value !== "string" || !value.trim() || value.length > 2048) return false;
    const url = new URL(value.trim());
    const host = url.hostname.toLowerCase();
    return url.protocol === "https:" && !url.username && !url.password && !url.port &&
      host.includes(".") && !/^\d+(\.\d+)*$/.test(host) && !host.endsWith(".local") &&
      !host.endsWith(".localhost") && host !== "rosariomarket.com.ar" && !host.endsWith(".rosariomarket.com.ar");
  } catch { return false; }
}
function paymentMode(config, connected) {
  if (!config?.enabled) return null;
  if (isSafeHttpsUrl(config.paymentLink)) return "link";
  return connected && !config.paymentLink ? "automatic" : null;
}
module.exports = {isSafeHttpsUrl,paymentMode};
