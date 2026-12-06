// Loads the Lightwire core (qrcode-generator + LW) out of a built lightwire HTML file,
// so the tests exercise exactly the code that ships.
const fs = require("fs");
module.exports = function loadCore(htmlPath) {
  const html = fs.readFileSync(htmlPath, "utf8");
  const m = html.match(/<script type="text\/plain" id="libsrc">([\s\S]*?)<\/script>/);
  if (!m) throw new Error("no #libsrc block in " + htmlPath);
  return new Function(m[1] + ";return LW;")();
};
