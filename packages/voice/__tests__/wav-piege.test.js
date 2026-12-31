'use strict';
const { decodeWav } = require('../src/local/wav');

function wav(rate) {
  const bytes = Buffer.alloc(48);
  bytes.write('RIFF', 0); bytes.write('WAVEfmt ', 8); bytes.writeUInt32LE(16, 16); bytes.writeUInt16LE(1, 20); bytes.writeUInt16LE(1, 22);
  bytes.writeUInt32LE(rate, 24); bytes.writeUInt16LE(16, 34); bytes.write('data', 36); bytes.writeUInt32LE(4, 40);
  return bytes;
}

test.each([[0], [1], [100], [4000000000]])('une cadence de %i Hz est refusée : la ramener à 16 kHz réserverait des gigaoctets', (rate) => {
  expect(() => decodeWav(wav(rate))).toThrow('UNSUPPORTED_WAV_FORMAT');
});

test.each([[8000], [16000], [48000], [192000]])('%i Hz est accepté', (rate) => expect(decodeWav(wav(rate)).sampleRate).toBe(rate));
