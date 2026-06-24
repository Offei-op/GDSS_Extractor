const assert = require("node:assert/strict");
const fs = require("node:fs");
const vm = require("node:vm");

const source = fs.readFileSync("public/app.js", "utf8");
const start = source.indexOf("function nextSequentialName");
const end = source.indexOf("function fileToData");
assert.ok(start >= 0 && end > start, "Could not locate grouping functions in app.js");

const context = {};
vm.runInNewContext(source.slice(start, end), context);

assert.equal(context.nextSequentialName("IMG_0009.jpg"), "IMG_0010.jpg");
assert.equal(context.nextSequentialName("product99.png"), "product100.png");
assert.equal(context.nextSequentialName("front.jpg"), "");

const files = [
  { name: "IMG_0001.jpg" },
  { name: "IMG_0002.jpg" },
  { name: "IMG_0004.jpg" },
  { name: "IMG_0005.jpg" },
];

assert.equal(
  JSON.stringify(context.groupFiles(files, "sequential").map((group) => group.map((file) => file.name))),
  JSON.stringify([["IMG_0001.jpg", "IMG_0002.jpg"], ["IMG_0004.jpg", "IMG_0005.jpg"]]),
);
assert.equal(context.groupFiles(files, "one").length, 4);
assert.equal(context.groupFiles(files, "all").length, 1);

console.log("Grouping tests passed");
