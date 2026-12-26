/** The camera scanner inside the frame: there is no camera, so the app offers typing instead. */
export default class QrScanner {
  static hasCamera = async () => false;
  start = async () => { throw new Error("No camera in a guide"); };
  stop() {}
  destroy() {}
}
