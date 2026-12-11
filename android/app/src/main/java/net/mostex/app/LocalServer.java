package net.mostex.app;

import android.content.res.AssetManager;
import android.util.Log;

import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.InetAddress;
import java.net.ServerSocket;
import java.net.Socket;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

/**
 * Мини HTTP-сервер: раздаёт файлы www/ из assets на 127.0.0.1.
 * Страница загружается по http:// — тогда fetch к доскам (http://IP)
 * идёт как обычный HTTP-запрос без ограничений file://-контекста.
 */
public class LocalServer {
    private static final String TAG = "MosTexServer";

    private final AssetManager assets;
    private ServerSocket serverSocket;
    private ExecutorService pool;

    public LocalServer(AssetManager assets) {
        this.assets = assets;
    }

    public void start(int port) throws IOException {
        serverSocket = new ServerSocket(port, 16, InetAddress.getByName("127.0.0.1"));
        pool = Executors.newCachedThreadPool();
        Thread acceptor = new Thread(() -> {
            while (!serverSocket.isClosed()) {
                try {
                    Socket socket = serverSocket.accept();
                    pool.execute(() -> handle(socket));
                } catch (IOException e) {
                    // сокет закрыт — выходим
                }
            }
        }, "mostex-http-acceptor");
        acceptor.setDaemon(true);
        acceptor.start();
        Log.i(TAG, "listening on 127.0.0.1:" + port);
    }

    public void stop() {
        try {
            if (serverSocket != null) serverSocket.close();
        } catch (IOException ignored) { }
        if (pool != null) pool.shutdownNow();
    }

    private void handle(Socket socket) {
        try {
            socket.setSoTimeout(5000);
            InputStream in = socket.getInputStream();
            OutputStream out = socket.getOutputStream();

            String requestLine = readLine(in);
            if (requestLine == null || requestLine.isEmpty()) { socket.close(); return; }
            String[] parts = requestLine.split(" ");
            if (parts.length < 2) { socket.close(); return; }
            String method = parts[0];
            String path = parts[1].split("\\?")[0];

            // дочитываем заголовки
            String header;
            while ((header = readLine(in)) != null && !header.isEmpty()) { }

            if (!method.equals("GET") && !method.equals("HEAD")) {
                respond(out, "405 Method Not Allowed", "text/plain; charset=utf-8", new byte[0]);
                socket.close();
                return;
            }
            if (path.equals("/") || path.isEmpty()) path = "/index.html";

            byte[] body;
            try (InputStream f = assets.open("www" + path)) {
                body = readAll(f);
            } catch (IOException e) {
                respond(out, "404 Not Found", "text/plain; charset=utf-8", "Not found".getBytes("UTF-8"));
                socket.close();
                return;
            }
            respond(out, "200 OK", mime(path), method.equals("HEAD") ? new byte[0] : body);
            socket.close();
        } catch (IOException e) {
            Log.w(TAG, "connection error: " + e.getMessage());
        }
    }

    private static void respond(OutputStream out, String status, String contentType, byte[] body) throws IOException {
        StringBuilder sb = new StringBuilder();
        sb.append("HTTP/1.1 ").append(status).append("\r\n");
        sb.append("Content-Type: ").append(contentType).append("\r\n");
        sb.append("Content-Length: ").append(body.length).append("\r\n");
        sb.append("Cache-Control: no-cache\r\n");
        sb.append("Connection: close\r\n\r\n");
        out.write(sb.toString().getBytes("UTF-8"));
        out.write(body);
        out.flush();
    }

    /** Читает строку до \n, отбрасывая \r. */
    private static String readLine(InputStream in) throws IOException {
        ByteArrayOutputStream buf = new ByteArrayOutputStream();
        int c;
        while ((c = in.read()) != -1) {
            if (c == '\n') break;
            if (c != '\r') buf.write(c);
            if (buf.size() > 8192) break;
        }
        if (c == -1 && buf.size() == 0) return null;
        return buf.toString("UTF-8");
    }

    /** Читает поток целиком (без readAllBytes — нужна совместимость со старыми API). */
    private static byte[] readAll(InputStream in) throws IOException {
        ByteArrayOutputStream buf = new ByteArrayOutputStream();
        byte[] chunk = new byte[8192];
        int n;
        while ((n = in.read(chunk)) != -1) buf.write(chunk, 0, n);
        return buf.toByteArray();
    }

    private static String mime(String path) {
        if (path.endsWith(".html")) return "text/html; charset=utf-8";
        if (path.endsWith(".css")) return "text/css; charset=utf-8";
        if (path.endsWith(".js")) return "application/javascript; charset=utf-8";
        if (path.endsWith(".json")) return "application/json; charset=utf-8";
        if (path.endsWith(".svg")) return "image/svg+xml";
        if (path.endsWith(".png")) return "image/png";
        if (path.endsWith(".jpg") || path.endsWith(".jpeg")) return "image/jpeg";
        if (path.endsWith(".ico")) return "image/x-icon";
        return "application/octet-stream";
    }
}
