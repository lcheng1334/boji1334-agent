const fs = require('fs');
const markedSource = fs.readFileSync('node_modules/marked/lib/marked.umd.js', 'utf-8').replace(/<\/script>/gi, '<\\/script>');
const html = `<!DOCTYPE html><html><head><script>${markedSource}</script></head><body><h1>Test</h1></body></html>`;
fs.writeFileSync('test.html', html);
console.log('done');
