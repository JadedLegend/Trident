// Who may talk to Trident's server.
// Trident listens only on this computer, but any web page open in your browser can still try to send
// it requests. Without these checks, a page you happened to visit could switch permissions to Off and
// then give the Lead orders. The checks:
//   - Host: the address asked for must be Trident's own (127.0.0.1 or localhost, on Trident's port).
//     This stops "DNS rebinding", where a website points its own name at your computer.
//   - Origin and Sec-Fetch-Site: a browser says which page a request comes from. Changes (anything but
//     GET) are accepted only from Trident's own page. Other sites may only open Trident's page itself
//     (a link or bookmark to it), not make it fetch things such as model lists.
//   - JSON only: Trident's page sends changes as JSON, and another site can't send JSON to it without
//     asking first, which Trident never agrees to.
// Local scripts without browser metadata must send X-Trident-Local: 1 for data reads.
// Changes from every client require Content-Type: application/json.

// Trident's own addresses. Browsers leave out port 80, so on 80 the bare names count too.
export const ownOrigins = (port) => {
  const names = ["127.0.0.1", "localhost"];
  return [...names.map((n) => `http://${n}:${port}`), ...(Number(port) === 80 ? names.map((n) => `http://${n}`) : [])];
};

const OWN_PAGE = "Only Trident's own page can do that.";

// Returns why a request is refused, or null when it may go ahead.
export function refuse({ method, url, headers }, port) {
  const host = String(headers.host ?? "").toLowerCase();
  const address = `http://${host}`; // the address the request was sent to
  if (!ownOrigins(port).includes(address)) return "Trident only answers at its own address on this computer.";
  const site = headers["sec-fetch-site"];
  const fromOwnPage = site === undefined || site === "same-origin" || site === "none";
  if (method === "GET" || method === "HEAD") {
    // Another site may link to Trident's page, but not fetch, embed or stream anything from it.
    const openingThePage = String(url ?? "").split("?")[0] === "/" && headers["sec-fetch-mode"] === "navigate" && headers["sec-fetch-dest"] === "document";
    if (openingThePage) return null;
    if (headers.origin !== undefined && String(headers.origin).toLowerCase() !== address) return OWN_PAGE;
    if (site === undefined) {
      if (headers.origin || headers["x-trident-local"] === "1") return null;
      return String(url ?? "").split("?")[0] === "/" ? null : OWN_PAGE;
    }
    return fromOwnPage ? null : OWN_PAGE;
  }
  // Browsers always name the page a change comes from, and Trident's page sends changes to its own
  // address. "null" means a page that hides where it is.
  if (headers.origin !== undefined && String(headers.origin).toLowerCase() !== address) return OWN_PAGE;
  if (!fromOwnPage) return OWN_PAGE;
  const type = String(headers["content-type"] ?? "").split(";")[0].trim().toLowerCase();
  if (type !== "application/json") return "Trident takes changes only as JSON.";
  return null;
}

// Runs first for every request. Adds the headers that keep other websites from using what Trident sends
// (images, scripts) or showing it inside their own pages to trick you into clicking, then refuses the
// request if it isn't allowed. Returns true when the request was refused and has been answered.
export function guard(req, res, port) {
  res.setHeader("cross-origin-resource-policy", "same-origin");
  res.setHeader("x-content-type-options", "nosniff");
  res.setHeader("content-security-policy", "frame-ancestors 'self'");
  res.setHeader("x-frame-options", "SAMEORIGIN");
  // Whether an answer is allowed depends on these, so a saved copy is never reused for another kind of request.
  res.setHeader("vary", "Origin, Sec-Fetch-Site, Sec-Fetch-Mode, Sec-Fetch-Dest, X-Trident-Local");
  const why = refuse(req, port);
  if (why) res.writeHead(403, { "content-type": "text/plain; charset=utf-8" }).end(why);
  return !!why;
}
