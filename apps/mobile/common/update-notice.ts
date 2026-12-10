export interface UpdateNotice {
  id: string;
  versionCode: number;
  versionName: string;
  notes: string;
  required: boolean;
}

export interface UpdateNoticePort {
  check(): Promise<UpdateNotice | null>;
  prompt(notice: UpdateNotice): Promise<boolean>;
  open(): void;
  busy(): boolean;
  postponedUntil(id: string): number;
  postpone(id: string, until: number): void;
  now(): number;
}

// Push payloads are hints only. Version, policy and download URLs come from check().
export function isUpdatePush(value: unknown): boolean {
  if (typeof value === 'string') {
    if (value.length > 4096) return false;
    try {
      return isUpdatePush(JSON.parse(value));
    } catch {
      return false;
    }
  }
  if (!value || typeof value !== 'object') return false;
  const message = value as Record<string, unknown>;
  return (
    message['type'] === 'app_update' && message['channel'] === 'direct_android'
  );
}

export class UpdateNoticeController {
  private active = false;
  private checking = false;
  private visibility = 0;
  private prompted = new Set<string>();
  private pendingClick = false;
  constructor(private readonly port: UpdateNoticePort) {}

  show() {
    this.active = true;
  }
  hide() {
    this.active = false;
    this.visibility++;
  }

  async check(fromNotification = false) {
    if (fromNotification) this.pendingClick = true;
    if (!this.active || this.checking || this.port.busy()) return;
    this.checking = true;
    const visibility = this.visibility;
    const clicked = this.pendingClick;
    this.pendingClick = false;
    try {
      let notice = await this.port.check();
      for (let attempt = 0; attempt < 2; attempt++) {
        if (
          !notice ||
          !this.active ||
          visibility !== this.visibility ||
          this.port.busy()
        ) {
          if (clicked && (!this.active || visibility !== this.visibility))
            this.pendingClick = true;
          return;
        }
        if (
          !notice.required &&
          !clicked &&
          (this.prompted.has(notice.id) ||
            this.port.postponedUntil(notice.id) > this.port.now())
        )
          return;
        const accepted = await this.port.prompt(notice);
        if (!this.active || visibility !== this.visibility) return;
        this.prompted.add(notice.id);
        if (!accepted && !notice.required) {
          this.port.postpone(notice.id, this.port.now() + 86400000);
          return;
        }
        // Revalidate policy and availability; never trust a push download address.
        const current = await this.port.check();
        if (!this.active || visibility !== this.visibility || this.port.busy())
          return;
        if (current?.id === notice.id) {
          this.pendingClick = false;
          this.port.open();
          return;
        }
        notice = current;
      }
    } finally {
      this.checking = false;
      if (this.pendingClick && this.active) void this.check().catch(() => {});
    }
  }
}
