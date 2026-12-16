import { pasteboard } from '@kit.BasicServicesKit';

export async function copyDeviceText(text: string): Promise<void> {
  const data = pasteboard.createData(pasteboard.MIMETYPE_TEXT_PLAIN, text);
  const properties = data.getProperty();
  properties.shareOption = pasteboard.ShareOption.LOCALDEVICE;
  data.setProperty(properties);
  await pasteboard.getSystemPasteboard().setData(data);
}
