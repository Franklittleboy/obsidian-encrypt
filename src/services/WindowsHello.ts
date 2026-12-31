import { type App, Notice, Platform } from 'obsidian';
import { CryptoHelperV3, decodeBase64, encodeBase64 } from './CryptoHelperV3.ts';
import source from './WindowsHello.ps1?raw';

const storageKey = 'meld-encrypt-personal:windows-hello:v1';
type Binding = { wrappedKey: string; sealed: string };

function isBinding(value: unknown): value is Binding {
	return !!value && typeof value === 'object'
		&& 'wrappedKey' in value && typeof value.wrappedKey === 'string'
		&& 'sealed' in value && typeof value.sealed === 'string';
}

// The command is static. Send only a random key or its wrapped form via stdin.
async function hello(action: 'bind' | 'unlock', data: string, signal: AbortSignal): Promise<string> {
	if (!(Platform.isDesktop && Platform.isDesktopApp && Platform.isWin) || signal.aborted) return '';
	const desktop = window as Window & { require: (id: string) => unknown };
	const { execFile } = desktop.require('child_process') as typeof import('node:child_process');
	const { env } = desktop.require('process') as typeof import('node:process');
	const root = env.SystemRoot ?? 'C:\\Windows';
	const powershell = root + '\\System32\\WindowsPowerShell\\v1.0\\powershell.exe';
	return new Promise(resolve => {
		const child = execFile(powershell, ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', source], {
			signal, timeout: 90000, maxBuffer: 65536, cwd: root, windowsHide: true,
		}, (error, stdout) => {
			if (signal.aborted) return resolve('');
			if (error) {
				if (error.code === 11) new Notice('系统验证暂不可用。请检查登录选项中是否已设置人脸、指纹或登录码。(11)');
				else if (error.code === 12 || error.code === 13) new Notice('本机密钥不支持所需的保护策略或加密方式，请使用密码。(' + error.code + ')');
				else if (error.code !== 14) new Notice('无法运行验证程序，请检查系统脚本权限。');
				return resolve('');
			}
			const result = stdout.trim();
			try {
				resolve(decodeBase64(result).length === (action === 'bind' ? 256 : 32) ? result : '');
			} catch { resolve(''); }
		});
		child.stdin?.on('error', () => resolve(''));
		child.stdin?.end(action + ':' + data);
	});
}

export class WindowsHello {
	readonly name = 'Windows Hello';

	constructor(private app: App, private vaultPath: string) {}

	private read(): unknown {
		return this.app.loadLocalStorage(storageKey);
	}

	get vaultState(): 'off' | 'pending' | 'bound' {
		const value = this.read();
		return isBinding(value) ? 'bound' : value === 'pending' ? 'pending' : 'off';
	}

	setVaultEnabled(enabled: boolean) {
		try {
			if (!enabled || this.vaultState === 'off') this.app.saveLocalStorage(storageKey, enabled ? 'pending' : null);
			return true;
		} catch {
			new Notice('无法保存本机解锁设置，请检查本地存储。');
			return false;
		}
	}

	async bindVault(password: string, signal: AbortSignal) {
		try {
			if (!password || this.vaultState !== 'pending') return false;
			const key = encodeBase64(crypto.getRandomValues(new Uint8Array(32)));
			const wrappedKey = await hello('bind', key, signal);
			if (!wrappedKey || signal.aborted) return false;
			const sealed = await new CryptoHelperV3().encryptToBase64(password, key + '\0' + this.vaultPath);
			if (signal.aborted || this.vaultState !== 'pending') return false;
			this.app.saveLocalStorage(storageKey, { wrappedKey, sealed });
			return true;
		} catch { return false; }
	}

	async unlockVault(signal: AbortSignal) {
		try {
			const binding = this.read();
			if (!isBinding(binding) || decodeBase64(binding.wrappedKey).length !== 256) return '';
			const key = await hello('unlock', binding.wrappedKey, signal);
			if (!key || signal.aborted) return '';
			const result = await new CryptoHelperV3().decryptFromBase64(binding.sealed, key + '\0' + this.vaultPath);
			const current = this.read();
			return !signal.aborted && isBinding(current) && current.sealed === binding.sealed ? result ?? '' : '';
		} catch { return ''; }
	}
}
