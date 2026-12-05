'use strict';

const { request, connectRaw, parseResponses } = require('./http');
const { wsFrame, readFrames, openRawWebSocket } = require('./websocket');

module.exports = { httpRequest: request, connectRaw, parseHttpResponses: parseResponses, wsFrame, readWsFrames: readFrames, openRawWebSocket };
