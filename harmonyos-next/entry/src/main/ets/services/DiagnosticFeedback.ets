import { bundleManager } from '@kit.AbilityKit';
import { deviceInfo } from '@kit.BasicServicesKit';
import { http } from '@kit.NetworkKit';
import { cryptoFramework } from '@kit.CryptoArchitectureKit';
import { util } from '@kit.ArkTS';
import { DiagnosticEnvironment, DiagnosticSubmission, deviceDiagnostics, diagnosticSubmission } from './Diagnostics';

export const DIAGNOSTIC_COLLECTOR = 'https://vm-0-2-ubuntu.tail1f6fc4.ts.net/submit';

interface DiagnosticReceipt {
  ok?: boolean;
  messageSha256?: string;
}

export function previewSubmission(): DiagnosticSubmission {
  const environment: DiagnosticEnvironment = {
    appVersion: 'unknown', versionCode: 0, apiLevel: 0, systemVersion: 'unknown', model: 'unknown'
  };
  try {
    const bundle = bundleManager.getBundleInfoForSelfSync(bundleManager.BundleFlag.GET_BUNDLE_INFO_DEFAULT);
    environment.appVersion = bundle.versionName;
    environment.versionCode = bundle.versionCode;
    environment.apiLevel = deviceInfo.sdkApiVersion;
    environment.systemVersion = deviceInfo.distributionOSVersion;
    environment.model = deviceInfo.productModel;
  } catch {
    // Missing device metadata does not prevent local review.
  }
  return diagnosticSubmission(environment, deviceDiagnostics.rows());
}

let sending = false;

export async function submitDiagnostics(snapshot: DiagnosticSubmission): Promise<string> {
  if (sending) return '已有一份诊断正在提交。';
  sending = true;
  const uncertain = '未能核实是否已保存。不会自动重发，请避免重复提交。';
  try {
    const digest = cryptoFramework.createMd('SHA256');
    digest.updateSync({ data: new util.TextEncoder().encodeInto(snapshot.message) });
    const expected = Array.from(digest.digestSync().data, byte => byte.toString(16).padStart(2, '0')).join('');
    const request = http.createHttp();
    try {
      const response = await request.request(DIAGNOSTIC_COLLECTOR, {
        method: http.RequestMethod.POST, header: { 'Content-Type': 'application/json' },
        extraData: JSON.stringify(snapshot), expectDataType: http.HttpDataType.STRING,
        maxRedirects: 0, usingCache: false, connectTimeout: 8000, readTimeout: 15000, maxLimit: 8192
      });
      if (response.responseCode === 429) return '提交过于频繁，请稍后手动提交。';
      if (response.responseCode === 400 || response.responseCode === 413) return '反馈服务拒收了这份诊断。';
      if (response.responseCode !== 200 || typeof response.result !== 'string') return uncertain;
      const reply = JSON.parse(response.result) as DiagnosticReceipt;
      if (reply?.ok === true && reply.messageSha256 === expected) return '诊断已提交，已核对服务端保存回执。';
      return uncertain;
    } finally {
      request.destroy();
    }
  } catch {
    return uncertain;
  } finally {
    sending = false;
  }
}
