const { createHash, randomUUID } = require('node:crypto');

module.exports = {
  randomUUID,
  CryptoDigestAlgorithm: { SHA256: 'SHA-256' },
  digestStringAsync: async (_algorithm, value) => createHash('sha256').update(value).digest('hex'),
};
