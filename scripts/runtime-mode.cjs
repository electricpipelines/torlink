'use strict';

const PACKAGED_RUNTIME_MODE = 'production';

function configurePackagedRuntime(env) {
  if (env === null || typeof env !== 'object') {
    throw new TypeError('torlnk: runtime environment must be an object');
  }

  if (env.NODE_ENV !== undefined && env.NODE_ENV !== PACKAGED_RUNTIME_MODE) {
    throw new Error('torlnk: the packaged CLI requires NODE_ENV=production');
  }

  env.NODE_ENV = PACKAGED_RUNTIME_MODE;
}

module.exports = {
  PACKAGED_RUNTIME_MODE,
  configurePackagedRuntime,
};
