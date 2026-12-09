export type PaymentResult = 'opened' | 'returned' | 'cancelled' | 'unconfirmed';
type NativeResult = Exclude<PaymentResult, 'opened'>;

export function createNativePaymentResult() {
  let complete: ((result: NativeResult) => void) | null = null;
  let hidden = false;
  return {
    wait(start: (finish: (result: NativeResult) => void) => void) {
      return new Promise<NativeResult>((resolve, reject) => {
        hidden = false;
        const finish = (result: NativeResult) => {
          if (complete !== finish) return;
          complete = null;
          resolve(result);
        };
        complete = finish;
        try {
          start(finish);
        } catch (error) {
          complete = null;
          reject(error);
        }
      });
    },
    hide() {
      hidden = complete !== null;
    },
    show() {
      // A provider can return to the page without delivering its SDK callback.
      if (hidden && complete) {
        complete('unconfirmed');
        return true;
      }
      return false;
    },
    dispose() {
      complete?.('unconfirmed');
    },
  };
}
