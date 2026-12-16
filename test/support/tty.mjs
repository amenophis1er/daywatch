// Loaded with `node --import` by test/cli.test.js: stdin and stdout are made to look like a terminal (isTTY, a width,
// a raw mode that does nothing), so that `daywatch setup` asks its questions as at a terminal, and readline runs in
// its terminal mode: it echoes each key typed to stdout itself, as a terminal shows it. What stdout gets is then what
// the person would see: a secret typed must not be in it. The test answers line by line, as each question is asked.
Object.defineProperty(process.stdin, 'isTTY', { value: true });
process.stdin.setRawMode = () => process.stdin;
Object.defineProperty(process.stdout, 'isTTY', { value: true });
Object.defineProperty(process.stdout, 'columns', { value: 200 });
Object.defineProperty(process.stdout, 'rows', { value: 50 });
