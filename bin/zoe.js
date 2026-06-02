#!/usr/bin/env node
const { runCli } = require('../dist/zoe/cli');
runCli(process.argv).catch((err) => {
  console.error('Unhandled error:', err);
  process.exit(1);
});
