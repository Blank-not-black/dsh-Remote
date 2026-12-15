package com.dshremote.app;

import java.io.*;
import java.net.HttpURLConnection;

/** Keep one unpublished output stream. Never append bytes from another representation. */
final class ResumableDownload {
  interface Source {
    HttpURLConnection open() throws Exception;
    void release(HttpURLConnection request);
    void progress(long received);
  }

  private static final class Rejected extends IOException {
    Rejected(String message) { super(message); }
  }

  static long copy(Source source, OutputStream out) throws Exception {
    long received = 0, total = -1;
    String tag = null;
    byte[] buffer = new byte[32768];
    for (int attempt = 0; ; attempt++) {
      HttpURLConnection request = null;
      boolean writing = false;
      try {
        request = source.open();
        request.setInstanceFollowRedirects(false);
        request.setConnectTimeout(15000);
        request.setReadTimeout(45000);
        request.setRequestProperty("Accept-Encoding", "identity");
        if (received > 0) {
          request.setRequestProperty("Range", "bytes=" + received + "-");
          request.setRequestProperty("If-Range", tag);
        }
        int status = request.getResponseCode();
        if (status == 408 || status == 502 || status == 503 || status == 504)
          throw new IOException("网络连接暂时中断");
        if (status != 200 && status != 206)
          throw new Rejected(status == 401 || status == 403 ? "下载鉴权失败或设备已失效"
              : status == 413 ? "文件超出中转大小限制" : status == 429 ? "中转繁忙或文件流量不足" : "下载失败（" + status + "）");
        long length = request.getContentLengthLong();
        String etag = request.getHeaderField("ETag");
        if (received == 0) {
          if (status != 200) throw new Rejected("下载范围异常");
          total = length;
          tag = etag;
        } else {
          String expected = "bytes " + received + "-" + (total - 1) + "/" + total;
          if (status != 206 || !tag.equals(etag) || length != total - received ||
              !expected.equals(request.getHeaderField("Content-Range")))
            throw new Rejected("文件已变化或不支持续传，请重新下载");
        }
        try (InputStream in = request.getInputStream()) {
          int count;
          while ((count = in.read(buffer)) != -1) {
            if (total >= 0 && count > total - received) throw new Rejected("文件长度异常");
            writing = true;
            out.write(buffer, 0, count);
            writing = false;
            received += count;
            source.progress(received);
          }
        }
        if (total >= 0 && received != total) throw new IOException("文件未完整接收，请重新下载");
        return received;
      } catch (Rejected error) {
        throw error;
      } catch (IOException interrupted) {
        if (writing || attempt >= 3 || received > 0 && (received >= total || tag == null ||
            !tag.startsWith("\"") || !tag.endsWith("\""))) throw interrupted;
      } finally {
        if (request != null) source.release(request);
      }
      Thread.sleep(1000L << attempt);
    }
  }
}
