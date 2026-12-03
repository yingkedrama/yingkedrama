export interface AndroidInfo {
  platform: string;
  packageName: string;
  versionCode: number;
  versionName: string;
  sdk: number;
}
export interface UpdateRelease {
  releaseId: string;
  packageName: string;
  versionCode: number;
  versionName: string;
  sizeBytes: number;
  sha256: string;
  certificateSha256: string;
  minSdk: number;
  notes: string;
  required: boolean;
  downloadUrl: string;
}
export interface UpdateState {
  phase:
    | 'idle'
    | 'checking'
    | 'current'
    | 'available'
    | 'downloading'
    | 'downloaded'
    | 'installing'
    | 'error';
  progress: number;
  update: UpdateRelease | null;
  info: AndroidInfo | null;
  error: string;
  installPermissionNeeded: boolean;
}
export interface UpdatePort {
  info(): Promise<AndroidInfo>;
  check(info: AndroidInfo): Promise<{ update: UpdateRelease | null }>;
  download(
    update: UpdateRelease,
    progress: (n: number) => void,
  ): Promise<string>;
  verify(update: UpdateRelease, path: string): Promise<void>;
  canInstall(): Promise<boolean>;
  openInstallPermission(): Promise<void>;
  install(update: UpdateRelease, path: string): Promise<void>;
  restore(update: UpdateRelease): Promise<{
    phase: 'downloading' | 'downloaded';
    progress: number;
    path?: string;
  } | null>;
  cancel(): void;
}
export class UpdateController {
  state: UpdateState = {
    phase: 'idle',
    progress: 0,
    update: null,
    info: null,
    error: '',
    installPermissionNeeded: false,
  };
  private generation = 0;
  private path = '';
  constructor(
    private readonly port: UpdatePort,
    private readonly emit: (state: UpdateState) => void,
  ) {}
  private patch(value: Partial<UpdateState>) {
    this.state = { ...this.state, ...value };
    this.emit(this.state);
  }
  async check() {
    if (['checking', 'downloading', 'installing'].includes(this.state.phase))
      return;
    const generation = ++this.generation;
    this.path = '';
    this.patch({
      phase: 'checking',
      error: '',
      progress: 0,
      installPermissionNeeded: false,
    });
    try {
      const info = await this.port.info();
      if (generation !== this.generation) return;
      if (info.platform !== 'android')
        throw new Error('此更新入口仅支持 Android 安装包');
      const { update } = await this.port.check(info);
      if (generation !== this.generation) return;
      if (
        update &&
        (update.packageName !== info.packageName ||
          update.versionCode <= info.versionCode ||
          update.minSdk > info.sdk ||
          !/^https:\/\/[^/]+\/app-downloads\/[a-f0-9-]{36}\/\d{10}\/[a-f0-9]{64}$/.test(
            update.downloadUrl,
          ) ||
          !/^[a-f0-9]{64}$/.test(update.sha256) ||
          !/^[a-f0-9]{64}$/.test(update.certificateSha256) ||
          update.sizeBytes < 100 ||
          update.sizeBytes > 67108864)
      )
        throw new Error('更新信息无效，请稍后重试');
      this.patch({ info, update, phase: update ? 'available' : 'current' });
      if (update) {
        const restored = await this.port.restore(update);
        if (generation !== this.generation) return;
        if (restored?.phase === 'downloaded' && restored.path) {
          this.path = restored.path;
          this.patch({ phase: 'downloaded', progress: 100 });
        } else if (restored?.phase === 'downloading') {
          void this.download();
        }
      }
    } catch (e) {
      if (generation === this.generation)
        this.patch({
          phase: 'error',
          error: e instanceof Error ? e.message : '检查更新失败',
        });
    }
  }
  async download() {
    const update = this.state.update;
    if (
      !update ||
      !['available', 'error', 'downloaded'].includes(this.state.phase)
    )
      return;
    const generation = ++this.generation;
    this.path = '';
    this.patch({
      phase: 'downloading',
      progress: 0,
      error: '',
      installPermissionNeeded: false,
    });
    try {
      const path = await this.port.download(update, (n) => {
        if (generation === this.generation && Number.isFinite(n)) {
          const progress = Math.max(this.state.progress, Math.min(100, n));
          if (progress !== this.state.progress) this.patch({ progress });
        }
      });
      if (generation !== this.generation) return;
      this.path = path;
      this.patch({ phase: 'downloaded', progress: 100 });
    } catch (error) {
      if (generation === this.generation)
        this.patch({
          phase: 'error',
          error:
            error instanceof Error && error.message
              ? error.message
              : '下载或安装包校验失败，请重新检查更新',
        });
    }
  }
  async install() {
    const update = this.state.update;
    if (!update || !this.path || this.state.phase !== 'downloaded') return;
    const generation = ++this.generation;
    this.patch({ phase: 'installing', error: '' });
    let verified = false;
    try {
      if (!(await this.port.canInstall())) {
        if (generation === this.generation)
          this.patch({
            phase: 'downloaded',
            installPermissionNeeded: true,
            error: '请先允许呼拉圈安装应用，再返回重试安装',
          });
        return;
      }
      if (generation !== this.generation) return;
      this.patch({ installPermissionNeeded: false });
      await this.port.verify(update, this.path);
      verified = true;
      if (generation !== this.generation) return;
      await this.port.install(update, this.path);
      if (generation === this.generation) this.patch({ phase: 'downloaded' });
    } catch (error) {
      if (generation === this.generation) {
        if (!verified) this.path = '';
        this.patch({
          phase: verified ? 'downloaded' : 'error',
          error: !verified
            ? '安装包校验失败，请重新下载'
            : error instanceof Error && error.message
              ? error.message
              : '安装未完成，请允许此应用安装更新后重试',
        });
      }
    }
  }
  async openInstallPermission() {
    if (
      this.state.phase !== 'downloaded' ||
      !this.state.installPermissionNeeded
    )
      return;
    const generation = this.generation;
    try {
      await this.port.openInstallPermission();
    } catch (error) {
      if (generation !== this.generation) return;
      this.patch({
        error:
          error instanceof Error ? error.message : '无法打开系统安装权限设置',
      });
    }
  }
  async refreshInstallPermission() {
    if (
      this.state.phase !== 'downloaded' ||
      !this.state.installPermissionNeeded
    )
      return;
    const generation = this.generation;
    try {
      if ((await this.port.canInstall()) && generation === this.generation)
        this.patch({ installPermissionNeeded: false, error: '' });
    } catch {
      /* Keep the downloaded APK and explicit permission action. */
    }
  }
  cancel() {
    this.generation++;
    this.port.cancel();
    this.path = '';
    this.patch({
      phase: this.state.update ? 'available' : 'idle',
      progress: 0,
      error: '',
      installPermissionNeeded: false,
    });
  }
}
