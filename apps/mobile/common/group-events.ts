export type GroupEvent = { event: string; data: string };

export class GroupEventDecoder {
  private frame = '';

  push(chunk: string, onEvent: (event: GroupEvent) => void) {
    for (let offset = 0; offset < chunk.length; offset++) {
      this.frame += chunk.charAt(offset);
      if (this.frame.endsWith('\n\n') || this.frame.endsWith('\r\n\r\n')) {
        const lines = this.frame.split('\n');
        this.frame = '';
        let event = 'message';
        const data: string[] = [];
        for (const raw of lines) {
          const line = raw.replace(/\r$/, '');
          if (line.startsWith('event:')) event = line.slice(6).trim();
          if (line.startsWith('data:'))
            data.push(line.slice(5).replace(/^ /, ''));
        }
        if (data.length) onEvent({ event, data: data.join('\n') });
      } else if (this.frame.length > 16384) {
        this.frame = '';
        throw new Error('群聊消息响应过大');
      }
    }
  }
}
