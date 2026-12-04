import { describe, it, expect } from 'vitest';
import { spawnSync } from 'child_process';
import * as fs from 'fs';
import * as path from 'path';
import { buildRestartCommand, buildListenProbe, defaultSshUser, resolveSshLogin } from '../../src/ssh-restart-runtime';

function shSyntaxOk(cmd: string): boolean {
  const r = spawnSync('sh', ['-n', '-c', cmd]);
  return r.status === 0;
}

describe('buildRestartCommand', () => {
  it('tries systemd, then the named init script, then WAGO runtime for the default service', () => {
    const cmd = buildRestartCommand('codesyscontrol', { wagoFallback: true, sudo: 'stdin' });
    const iSystemd = cmd.indexOf('systemctl restart');
    const iInit = cmd.indexOf('/etc/init.d/');
    const iWago = cmd.indexOf('/etc/init.d/runtime start');
    expect(iSystemd).toBeGreaterThan(-1);
    expect(iInit).toBeGreaterThan(iSystemd);
    expect(iWago).toBeGreaterThan(iInit);
    // WAGO's init script has no "restart" verb.
    expect(cmd).not.toContain('/etc/init.d/runtime restart');
  });

  it('leaves the WAGO fallback out when a service is named', () => {
    const cmd = buildRestartCommand('mycodesys', { wagoFallback: false, sudo: 'stdin' });
    expect(cmd).not.toContain('/etc/init.d/runtime');
    expect(cmd).toContain('mycodesys');
  });

  it('runs as root without sudo, else with sudo -S (password) or sudo -n (key)', () => {
    const pw = buildRestartCommand('codesyscontrol', { wagoFallback: true, sudo: 'stdin' });
    const key = buildRestartCommand('codesyscontrol', { wagoFallback: true, sudo: 'noninteractive' });
    expect(pw).toContain('[ "$(id -u)" = 0 ]');
    expect(pw).toContain('sudo -S');
    expect(key).toContain('sudo -n');
    expect(key).not.toContain('sudo -S');
  });

  it('produces valid shell, also for a service name with a quote', () => {
    for (const svc of ['codesyscontrol', "odd'name"]) {
      for (const sudo of ['stdin', 'noninteractive'] as const) {
        expect(shSyntaxOk(buildRestartCommand(svc, { wagoFallback: true, sudo }))).toBe(true);
      }
    }
  });
});

describe('buildListenProbe', () => {
  it('falls back from ss to netstat and matches the exact port', () => {
    const p = buildListenProbe(11740);
    expect(p).toContain('ss -tln');
    expect(p).toContain('netstat -tln');
    expect(p).toContain(':11740[[:space:]]');
    expect(shSyntaxOk(p)).toBe(true);
  });
});

// Until 2026-12-04 a default host, user and SSH / sudo password were built
// into the code and the tool description. Nothing is built in now.
describe('resolveSshLogin', () => {
  it('has no built-in host or password', () => {
    expect(() => resolveSshLogin({}, {})).toThrow(/no host/);
    expect(() => resolveSshLogin({ host: 'plc-a', auth: 'password' }, {})).toThrow(/needs a password/);
  });

  it('uses key auth when no password is known, password auth when one is', () => {
    expect(resolveSshLogin({ host: 'plc-a', user: 'root' }, {})).toEqual({ host: 'plc-a', user: 'root', auth: 'key' });
    expect(resolveSshLogin({ host: 'plc-a', user: 'pi', password: 'pw' }, {}))
      .toEqual({ host: 'plc-a', user: 'pi', auth: 'password', password: 'pw', sudoPassword: 'pw' });
  });

  it('takes what a call leaves out from the environment, and an argument wins', () => {
    const env = { CODESYS_SSH_HOST: 'plc-env', CODESYS_SSH_USER: 'envuser', CODESYS_SSH_PASSWORD: 'envpw', CODESYS_SSH_SUDO_PASSWORD: 'envsudo' };
    expect(resolveSshLogin({}, env))
      .toEqual({ host: 'plc-env', user: 'envuser', auth: 'password', password: 'envpw', sudoPassword: 'envsudo' });
    expect(resolveSshLogin({ host: 'plc-a', user: 'root', password: 'pw', sudoPassword: 'su' }, env))
      .toEqual({ host: 'plc-a', user: 'root', auth: 'password', password: 'pw', sudoPassword: 'su' });
    // Forced key auth does not pick up the environment password.
    expect(resolveSshLogin({ auth: 'key' }, env)).toEqual({ host: 'plc-env', user: 'envuser', auth: 'key' });
  });

  it('falls back to the local user name, never to a fixed one', () => {
    expect(defaultSshUser({ CODESYS_SSH_USER: ' op ' })).toBe('op');
    expect(defaultSshUser({}).length).toBeGreaterThan(0);
  });

  it('keeps logins out of the source and the tool descriptions', () => {
    for (const f of ['ssh-restart-runtime.ts', 'ssh-version.ts', 'server.ts', 'bin.ts']) {
      const src = fs.readFileSync(path.join(__dirname, '..', '..', 'src', f), 'utf-8');
      expect(src, f).not.toMatch(/password:\s*'[^']+'/);
      expect(src, f).not.toMatch(/Default[^.']*:\s*[a-z0-9]*123\b/i);
    }
  });
});
