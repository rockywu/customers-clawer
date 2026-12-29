import { chromium } from 'playwright';

export function launchProfile(profile: string, blockServiceWorkers = false) {
  return chromium.launchPersistentContext(profile, {
    channel: 'chrome',
    ...(blockServiceWorkers ? {serviceWorkers:'block' as const} : {}),
    headless: false,
    chromiumSandbox: true,
    ignoreDefaultArgs: ['--use-mock-keychain', '--password-store=basic'],
    args: ['--no-first-run', '--no-default-browser-check', '--disable-sync'],
    viewport: null,
    timeout: 30000,
  });
}
