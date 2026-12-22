const maxFrameBytes = 16_384;

export class GroupEventBytes {
  private readonly frame = new Uint8Array(maxFrameBytes);
  private length = 0;

  push(chunk: ArrayBuffer, onFrame: (frame: Uint8Array) => void) {
    for (const byte of new Uint8Array(chunk)) {
      if (this.length === this.frame.length) {
        this.length = 0;
        throw new Error('群聊消息响应过大');
      }
      this.frame[this.length++] = byte;
      if (byte !== 10) continue;

      const end = this.length;
      const lf = this.frame[end - 2] === 10;
      const crlf =
        this.frame[end - 2] === 13 &&
        this.frame[end - 3] === 10 &&
        this.frame[end - 4] === 13;
      if (!lf && !crlf) continue;

      this.length = 0;
      onFrame(this.frame.subarray(0, end));
    }
  }
}
