'use strict';

// Disable hexo-theme-redefine's online version check during builds.
// The theme leaves an HTTPS socket open when the version endpoint returns a
// non-2xx response, which keeps the Node process alive and stalls CI builds.
const https = require('https');
const { EventEmitter } = require('events');
const originalGet = https.get;

https.get = function (url, ...args) {
  if (String(url).includes('redefine-version.ohevan.com')) {
    const emitter = new EventEmitter();
    process.nextTick(() => emitter.emit('error', new Error('theme version check disabled')));
    return emitter;
  }
  return originalGet.call(https, url, ...args);
};
