package com.lumir.mobile;

import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.net.Inet4Address;
import java.net.Inet6Address;
import java.net.InetAddress;
import java.net.UnknownHostException;
import java.nio.charset.StandardCharsets;
import java.util.Iterator;
import java.util.Locale;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.TimeUnit;
import okhttp3.HttpUrl;
import okhttp3.MediaType;
import okhttp3.OkHttpClient;
import okhttp3.Request;
import okhttp3.RequestBody;
import okhttp3.Response;
import okhttp3.ResponseBody;

/**
 * SSRF 安全的原生 HTTP 抓取插件（供「领域文献探索 / Research Atlas」绕过 WebView CORS）。
 * 严禁访问回环、RFC1918 内网、CGNAT、链路本地与云元数据地址，且限制 2 MB 响应体。
 */
@CapacitorPlugin(name = "LumirWebFetch")
public class WebFetchPlugin extends Plugin {

    private static final int MAX_RESPONSE_BYTES = 2 * 1024 * 1024;
    private static final int IO_BUFFER_BYTES = 16 * 1024;

    private final ExecutorService executor = Executors.newCachedThreadPool();

    private final OkHttpClient client = new OkHttpClient.Builder()
        .connectTimeout(15, TimeUnit.SECONDS)
        .readTimeout(20, TimeUnit.SECONDS)
        .writeTimeout(15, TimeUnit.SECONDS)
        .callTimeout(25, TimeUnit.SECONDS)
        .followRedirects(true)
        .followSslRedirects(true)
        .addNetworkInterceptor(chain -> {
            Request req = chain.request();
            validatePublicHttpUrl(req.url());
            return chain.proceed(req);
        })
        .build();

    private static boolean isBlockedIpv4(byte[] raw) {
        if (raw.length != 4) return true;
        int a = raw[0] & 0xff;
        int b = raw[1] & 0xff;
        if (a == 0 || a == 10 || a == 127) return true;
        if (a == 100 && b >= 64 && b <= 127) return true;
        if (a == 169 && b == 254) return true;
        if (a == 172 && b >= 16 && b <= 31) return true;
        if (a == 192 && b == 168) return true;
        if (a == 198 && (b == 18 || b == 19)) return true;
        if (a >= 224) return true;
        return false;
    }

    private static boolean isBlockedAddress(InetAddress addr) {
        if (
            addr.isLoopbackAddress() ||
            addr.isLinkLocalAddress() ||
            addr.isSiteLocalAddress() ||
            addr.isAnyLocalAddress() ||
            addr.isMulticastAddress()
        ) {
            return true;
        }
        byte[] raw = addr.getAddress();
        if (addr instanceof Inet4Address) {
            return isBlockedIpv4(raw);
        }
        if (addr instanceof Inet6Address && raw.length == 16) {
            int b0 = raw[0] & 0xff;
            int b1 = raw[1] & 0xff;
            // fc00::/7 unique local
            if ((b0 & 0xfe) == 0xfc) return true;
            // fe80::/10 link-local
            if (b0 == 0xfe && (b1 & 0xc0) == 0x80) return true;
            // IPv4-mapped ::ffff:a.b.c.d
            boolean mapped = true;
            for (int i = 0; i < 10; i++) {
                if (raw[i] != 0) {
                    mapped = false;
                    break;
                }
            }
            if (mapped && (raw[10] & 0xff) == 0xff && (raw[11] & 0xff) == 0xff) {
                return isBlockedIpv4(new byte[] { raw[12], raw[13], raw[14], raw[15] });
            }
        }
        return false;
    }

    private static void validatePublicHttpUrl(HttpUrl httpUrl) throws IOException {
        if (httpUrl == null) {
            throw new IOException("URL 格式无效");
        }
        String scheme = httpUrl.scheme().toLowerCase(Locale.ROOT);
        if (!"http".equals(scheme) && !"https".equals(scheme)) {
            throw new IOException("仅支持 http / https 协议");
        }
        String host = httpUrl.host();
        if (host == null || host.trim().isEmpty()) {
            throw new IOException("URL 缺少主机名");
        }
        String clean = host.trim().toLowerCase(Locale.ROOT);
        if (
            "localhost".equals(clean) ||
            clean.endsWith(".localhost") ||
            clean.endsWith(".local") ||
            clean.endsWith(".internal") ||
            "metadata.google.internal".equals(clean) ||
            "metadata.goog".equals(clean)
        ) {
            throw new IOException("安全策略已拦截本机或内网地址：" + clean);
        }
        try {
            InetAddress[] resolved = InetAddress.getAllByName(clean);
            if (resolved == null || resolved.length == 0) {
                throw new IOException("无法解析域名：" + clean);
            }
            for (InetAddress addr : resolved) {
                if (isBlockedAddress(addr)) {
                    throw new IOException("安全策略已拦截内网或保留 IP：" + addr.getHostAddress());
                }
            }
        } catch (UnknownHostException e) {
            throw new IOException("无法解析域名：" + clean, e);
        }
    }

    @PluginMethod
    public void request(PluginCall call) {
        String rawUrl = call.getString("url", "");
        String method = call.getString("method", "GET");
        JSObject headersObj = call.getObject("headers");
        String bodyStr = call.getString("body", null);

        if (rawUrl == null || rawUrl.trim().isEmpty()) {
            call.reject("URL 不能为空");
            return;
        }
        final String upperMethod = method == null ? "GET" : method.trim().toUpperCase(Locale.ROOT);
        if (!"GET".equals(upperMethod) && !"POST".equals(upperMethod)) {
            call.reject("仅支持 GET 或 POST 方法");
            return;
        }

        executor.execute(() -> {
            try {
                HttpUrl parsed = HttpUrl.parse(rawUrl.trim());
                validatePublicHttpUrl(parsed);

                Request.Builder builder = new Request.Builder()
                    .url(parsed)
                    .header("User-Agent", "LumirResearchAtlas/1.0 (Android)");

                String contentType = "application/json; charset=utf-8";
                if (headersObj != null) {
                    Iterator<String> keys = headersObj.keys();
                    while (keys.hasNext()) {
                        String k = keys.next();
                        if (k == null || k.trim().isEmpty() || "host".equalsIgnoreCase(k.trim())) continue;
                        String v = headersObj.getString(k);
                        if (v != null) {
                            if ("content-type".equalsIgnoreCase(k.trim())) {
                                contentType = v;
                            }
                            builder.header(k.trim(), v);
                        }
                    }
                }

                if ("POST".equals(upperMethod)) {
                    MediaType mt = MediaType.parse(contentType);
                    byte[] payload = (bodyStr == null ? "" : bodyStr).getBytes(StandardCharsets.UTF_8);
                    builder.post(RequestBody.create(payload, mt));
                } else {
                    builder.get();
                }

                try (Response resp = client.newCall(builder.build()).execute()) {
                    ResponseBody respBody = resp.body();
                    ByteArrayOutputStream out = new ByteArrayOutputStream();
                    if (respBody != null) {
                        try (InputStream is = respBody.byteStream()) {
                            byte[] buf = new byte[IO_BUFFER_BYTES];
                            int total = 0;
                            int n;
                            while ((n = is.read(buf)) != -1) {
                                int allow = Math.min(n, MAX_RESPONSE_BYTES - total);
                                if (allow <= 0) break;
                                out.write(buf, 0, allow);
                                total += allow;
                            }
                        }
                    }
                    JSObject res = new JSObject();
                    res.put("status", resp.code());
                    res.put("finalUrl", resp.request().url().toString());
                    res.put("contentType", resp.header("Content-Type", ""));
                    res.put("body", new String(out.toByteArray(), StandardCharsets.UTF_8));
                    call.resolve(res);
                }
            } catch (Exception e) {
                call.reject(e.getMessage() != null ? e.getMessage() : "原生网络请求失败", e);
            }
        });
    }
}
