export interface CredentialStore {
  get(name: string): string;
  set(name: string, value: string): boolean;
  remove(name: string): boolean;
  serialize?<T>(run: () => Promise<T>): Promise<T>;
}
let store: CredentialStore | null = null;
export function installCredentialStore(value: CredentialStore) {
  store = value;
}
export const credentials = {
  serialize<T>(run: () => Promise<T>): Promise<T> {
    return store?.serialize ? store.serialize(run) : run();
  },
  get(name: string): string {
    if (!store) throw new Error('设备安全存储尚未就绪');
    return store.get(name);
  },
  set(name: string, value: string) {
    if (!store || !store.set(name, value))
      throw new Error('凭据保存失败，请检查设备安全存储');
  },
  remove(name: string) {
    if (!store || !store.remove(name)) throw new Error('凭据删除失败');
  },
};
