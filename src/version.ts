declare const __APP_BUILD_ID__: string | undefined;

export const BUILD_VERSION: string =
  typeof __APP_BUILD_ID__ !== 'undefined' ? __APP_BUILD_ID__ : 'dev-local';
