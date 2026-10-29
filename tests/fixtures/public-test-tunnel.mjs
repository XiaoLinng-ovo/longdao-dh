// Local lifecycle fixture only: it does not create a real internet tunnel.
console.error('| https://fixture-' + process.pid + '-' + Date.now() + '.trycloudflare.com |');
setInterval(() => {}, 1000);
