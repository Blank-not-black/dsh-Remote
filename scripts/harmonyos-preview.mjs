// This is a release attachment only. Do not advertise it in the signed update catalog.
import { createHash } from 'node:crypto'
import { lstatSync, readFileSync } from 'node:fs'
import { join } from 'node:path'

// Pin the exact unsigned DevEco build verified with check-harmonyos-hap.ps1.
export function harmonyPreview(root, tag) {
  if (tag !== 'v0.9.4') return null
  const name = 'dsh-remote-harmonyos-0.6.27-rc.1-unsigned.hap'
  const path = 'release-assets/' + tag + '/' + name
  const file = join(root, path)
  const sha256 = '2bbc859f0fdd1cbfef4776ce84968be38bd1d37e62632eccd4b741c75df4fd9e'
  if (!lstatSync(file, { throwIfNoEntry: false })?.isFile() ||
      createHash('sha256').update(readFileSync(file)).digest('hex') !== sha256) {
    throw new Error('缺少已核验的未签名鸿蒙预览包或 SHA-256 不匹配，请检查 ' + path)
  }
  return {
    name, path, sha256,
    note: '## 鸿蒙重写进展\n\n' +
      '本次附带 HarmonyOS 0.6.27-rc.1（6270）**未签名开发预览包** `' + name + '`。' +
      '可在开发模拟器中体验会话、文件管理和手机、平板布局。普通真机无法直接安装，' +
      '开发者可按[自构建与签名指南](https://github.com/Blank-not-black/dsh-Remote/blob/v0.9.4/docs/harmonyos-self-build.md)准备签名。' +
      '正式签名版和应用市场测试将另行公布。'
  }
}
