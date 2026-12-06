const { suite } = require('uvu');
const assert = require('uvu/assert');

const EntityApiViewController = require('../../../public/js/components/entity-api-view/entity-api-view');

const test = suite('Entity API view');

function makeController(register) {
  const controller = new EntityApiViewController();
  controller.entity = { register };
  return controller;
}

test('registration with an expired session shows an error and permits retry', async () => {
  const controller = makeController(async () => {
    throw { status: 401, data: null };
  });

  await controller.register();

  assert.is(controller.isRegistering, false);
  assert.is(controller.isError, true);
  assert.match(controller.log[0].msg, /sign in again/i);

  controller.entity.register = async () => ({ data: { log: [] } });
  await controller.register();

  assert.is(controller.isSuccess, true);
  assert.is(controller.isError, false);
});

test('registration preserves structured server errors', async () => {
  const log = [{ level: 'error', msg: 'Invalid input' }];
  const controller = makeController(async () => {
    throw { status: 400, data: { log } };
  });

  await controller.register();

  assert.is(controller.isRegistering, false);
  assert.is(controller.isError, true);
  assert.is(controller.log, log);
});

test('registration shows a fallback for an unstructured failure', async () => {
  const controller = makeController(async () => {
    throw { status: 502, data: '<html>Bad gateway</html>' };
  });

  await controller.register();

  assert.is(controller.isRegistering, false);
  assert.is(controller.isError, true);
  assert.match(controller.log[0].msg, /registration failed/i);
});

test.run();
