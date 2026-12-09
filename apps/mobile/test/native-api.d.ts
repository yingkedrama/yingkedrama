// A minimal test double for transport/storage, not a declaration of native API compatibility.
interface TestRequest {
  url: string;
  method: string;
  data: object | string | undefined;
  timeout: number;
  header: Record<string, string>;
  success: (response: { statusCode: number; data: unknown }) => void;
  fail: () => void;
}
interface TestUni {
  getStorageSync: (key: string) => unknown;
  setStorageSync: (key: string, value: unknown) => void;
  removeStorageSync: (key: string) => void;
  request: (options: TestRequest) => void;
  uploadFile: (options: TestUpload) => void;
  navigateTo: (options: { url: string; fail?: () => void }) => void;
}
interface TestUpload {
  url: string;
  filePath: string;
  name: string;
  header: Record<string, string>;
  timeout: number;
  success: (response: { statusCode: number; data: string }) => void;
  fail: () => void;
}
declare var uni: TestUni;
