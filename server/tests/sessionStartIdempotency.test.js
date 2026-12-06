const assert = require('assert');
const mongoose = require('mongoose');

process.env.GEMINI_API_KEY = 'session-idempotency-test-placeholder';

const Session = require('../models/Session');
const chatController = require('../controllers/chatController');

const userId = new mongoose.Types.ObjectId();
const otherUserId = new mongoose.Types.ObjectId();
const legacyUserId = new mongoose.Types.ObjectId();
const startKey = '2ab16920-0c55-4ab8-99d5-56d1bbd04f08';
const anotherStartKey = 'dcad701b-b355-4ec1-ae8a-0d682b2798a5';

async function invokeCreate(user, key) {
  let responseStatus;
  let responseBody;
  let forwardedError;

  const req = {
    userId: user.toString(),
    get(headerName) {
      return headerName.toLowerCase() === 'idempotency-key' ? key : undefined;
    },
  };
  const res = {
    status(status) {
      responseStatus = status;
      return this;
    },
    json(body) {
      responseBody = JSON.parse(JSON.stringify(body));
      return this;
    },
  };

  await chatController.createNewSession(req, res, (error) => {
    forwardedError = error;
  });

  return { responseStatus, responseBody, forwardedError };
}

async function run() {
  const testUri = process.env.MONGODB_TEST_URI;
  if (!testUri) {
    throw new Error('Set MONGODB_TEST_URI to a dedicated test database before running this test.');
  }

  const parsedUri = new URL(testUri);
  const databaseName = parsedUri.pathname.replace(/^\/+/, '').split('/')[0];
  if (!['localhost', '127.0.0.1', '::1', '[::1]'].includes(parsedUri.hostname)) {
    throw new Error('MONGODB_TEST_URI must point to a local MongoDB instance.');
  }
  if (!databaseName || !/(?:^|[-_])test(?:$|[-_])/i.test(databaseName)) {
    throw new Error('The MONGODB_TEST_URI database name must include "test".');
  }

  const testUserIds = [userId, otherUserId, legacyUserId];
  let connected = false;

  try {
    await mongoose.connect(testUri);
    connected = true;
    await Session.init();

    const missingKey = await invokeCreate(userId, undefined);
    assert.strictEqual(missingKey.forwardedError.statusCode, 400);

    const malformedKey = await invokeCreate(userId, 'not-a-uuid');
    assert.strictEqual(malformedKey.forwardedError.statusCode, 400);
    assert.strictEqual(await Session.countDocuments({ userId }), 0);

    const [firstRequest, concurrentRequest] = await Promise.all([
      invokeCreate(userId, startKey),
      invokeCreate(userId, startKey),
    ]);

    assert.strictEqual(firstRequest.responseStatus, 201);
    assert.strictEqual(concurrentRequest.responseStatus, 201);
    const sessionId = firstRequest.responseBody.data._id;
    assert.strictEqual(concurrentRequest.responseBody.data._id, sessionId);
    assert.strictEqual(
      await Session.countDocuments({ userId, idempotencyKey: startKey }),
      1
    );
    assert.strictEqual(
      Object.prototype.hasOwnProperty.call(
        firstRequest.responseBody.data,
        'idempotencyKey'
      ),
      false
    );

    await Session.updateOne(
      { _id: sessionId },
      {
        $set: {
          messages: [
            { role: 'assistant', content: 'Synthetic opening question' },
            { role: 'user', content: 'Synthetic participant response' },
          ],
          isCompleted: true,
          probeCount: 3,
          summary: 'Synthetic interview summary',
        },
      }
    );

    const beforeReplay = await Session.findById(sessionId);
    const replay = await invokeCreate(userId, startKey);
    const afterReplay = await Session.findById(sessionId);

    assert.strictEqual(replay.responseBody.data._id, sessionId);
    assert.deepStrictEqual(afterReplay.messages, beforeReplay.messages);
    assert.strictEqual(afterReplay.isCompleted, beforeReplay.isCompleted);
    assert.strictEqual(afterReplay.probeCount, beforeReplay.probeCount);
    assert.strictEqual(afterReplay.summary, beforeReplay.summary);
    assert.strictEqual(afterReplay.createdAt.getTime(), beforeReplay.createdAt.getTime());
    assert.strictEqual(afterReplay.updatedAt.getTime(), beforeReplay.updatedAt.getTime());

    const freshIntent = await invokeCreate(userId, anotherStartKey);
    assert.strictEqual(freshIntent.responseStatus, 201);
    assert.notStrictEqual(freshIntent.responseBody.data._id, sessionId);
    assert.strictEqual(await Session.countDocuments({ userId }), 2);

    const otherUserIntent = await invokeCreate(otherUserId, startKey);
    assert.strictEqual(otherUserIntent.responseStatus, 201);
    assert.notStrictEqual(otherUserIntent.responseBody.data._id, sessionId);
    assert.strictEqual(
      await Session.countDocuments({ userId: otherUserId, idempotencyKey: startKey }),
      1
    );

    const legacySession = await Session.create({ userId: legacyUserId });
    const secondLegacySession = await Session.create({ userId: legacyUserId });
    assert.ok(await Session.findById(legacySession._id));
    assert.ok(await Session.findById(secondLegacySession._id));

    console.log('Session start idempotency tests passed.');
  } finally {
    if (connected) {
      try {
        await Session.deleteMany({ userId: { $in: testUserIds } });
      } finally {
        await mongoose.disconnect();
      }
    }
  }
}

run().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
