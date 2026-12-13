import hashlib
import os
import re
import time

import httpx
import psycopg
from psycopg.rows import dict_row


def send_message(client: httpx.Client, endpoint: str, chat_id: str, text: str) -> bool:
    try:
        response = client.post(endpoint, json={"chat_id": chat_id, "text": text})
        response.raise_for_status()
        return response.json().get("ok") is True
    except (httpx.HTTPError, ValueError, AttributeError):
        print("Telegram chưa xác nhận gửi tin.")
        return False


def handle_command(
    db, client: httpx.Client, endpoint: str, chat_id: str, text: str, chat_type: str = "private"
) -> None:
    parts = text.strip().split()
    command = parts[0].split("@", 1)[0].lower() if parts else ""

    if command in ("/start", "/help"):
        if command == "/start" and len(parts) == 2 and parts[1].startswith("link_"):
            token = parts[1][5:]
            if chat_type != "private":
                send_message(client, endpoint, chat_id, "Hãy mở liên kết trong chat riêng với bot để kết nối web.")
                return
            # "link_" + 58 hex characters stays within Telegram's 64-char
            # deep-link start payload limit.
            if not re.fullmatch(r"[a-f0-9]{58}", token):
                send_message(client, endpoint, chat_id, "Liên kết không hợp lệ hoặc đã hết hạn. Hãy tạo liên kết mới trên web.")
                return
            token_hash = hashlib.sha256(token.encode("ascii")).hexdigest()
            linked = db.execute(
                """
                UPDATE telegram_browser_links
                SET chat_id = %s, linked_at = now(), expires_at = NULL
                WHERE token_hash = %s AND chat_id IS NULL AND expires_at > now()
                RETURNING token_hash
                """,
                (chat_id, token_hash),
            ).fetchone()
            if linked:
                send_message(client, endpoint, chat_id, "Đã kết nối Telegram với trang web. Quay lại web để theo dõi linh kiện.")
                return
            existing = db.execute(
                "SELECT chat_id, expires_at FROM telegram_browser_links WHERE token_hash = %s",
                (token_hash,),
            ).fetchone()
            if existing and existing["chat_id"] == chat_id:
                send_message(client, endpoint, chat_id, "Web này đã được kết nối với Telegram. Bạn có thể quay lại web để chọn mã theo dõi.")
            elif existing and existing["chat_id"] is None and existing["expires_at"]:
                send_message(client, endpoint, chat_id, "Liên kết đã hết hạn. Hãy tạo liên kết mới trên web.")
            else:
                send_message(client, endpoint, chat_id, "Liên kết không hợp lệ hoặc đã được dùng trên tài khoản Telegram khác.")
            return
        send_message(
            client,
            endpoint,
            chat_id,
            "Bot cảnh báo linh kiện.\n"
            "/watch <MPN> — theo dõi mã linh kiện\n"
            "/unwatch <MPN> — bỏ theo dõi mã\n"
            "/list — xem các mã đang theo dõi\n"
            "Ví dụ: /watch RTX5090",
        )
        return

    if command == "/list":
        rows = db.execute(
            "SELECT mpn FROM telegram_subscriptions WHERE chat_id = %s ORDER BY mpn",
            (chat_id,),
        ).fetchall()
        message = "Bạn chưa theo dõi mã nào." if not rows else "Mã đang theo dõi:\n" + "\n".join(
            f"• {row['mpn']}" for row in rows
        )
        send_message(client, endpoint, chat_id, message)
        return

    if command not in ("/watch", "/unwatch"):
        return
    if len(parts) != 2 or not re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9._/+\-]{0,127}", parts[1]):
        send_message(client, endpoint, chat_id, "Cú pháp: /watch <MPN> hoặc /unwatch <MPN>")
        return

    mpn = parts[1].upper()
    if command == "/watch":
        exists = db.execute(
            "SELECT EXISTS (SELECT 1 FROM price_stock_timeseries WHERE mpn = %s)", (mpn,)
        ).fetchone()["exists"]
        if not exists:
            send_message(client, endpoint, chat_id, f"Chưa có dữ liệu cho {mpn}. Hãy kiểm tra lại MPN.")
            return
        db.execute(
            "INSERT INTO telegram_subscriptions (chat_id, mpn) VALUES (%s, %s) ON CONFLICT DO NOTHING",
            (chat_id, mpn),
        )
        send_message(client, endpoint, chat_id, f"Đã theo dõi {mpn}. Mình sẽ gửi cảnh báo giá và nguồn cung khi có dữ liệu mới.")
        return

    deleted = db.execute(
        "DELETE FROM telegram_subscriptions WHERE chat_id = %s AND mpn = %s RETURNING mpn",
        (chat_id, mpn),
    ).fetchone()
    message = f"Đã bỏ theo dõi {mpn}." if deleted else f"Bạn chưa theo dõi {mpn}."
    send_message(client, endpoint, chat_id, message)


def process_updates(db, client: httpx.Client, endpoint: str, token: str) -> None:
    state = db.execute("SELECT last_update_id FROM telegram_bot_state WHERE id = true").fetchone()
    offset = (state["last_update_id"] + 1) if state and state["last_update_id"] is not None else None
    try:
        response = client.get(
            f"https://api.telegram.org/bot{token}/getUpdates",
            params={"timeout": 0, **({"offset": offset} if offset is not None else {})},
        )
        response.raise_for_status()
        updates = response.json().get("result", [])
    except httpx.HTTPStatusError as exc:
        # Do not print the request URL: it contains the bot token.
        try:
            details = exc.response.json().get("description", "")
        except (ValueError, AttributeError):
            details = ""
        print(f"Telegram getUpdates lỗi HTTP {exc.response.status_code}: {details}")
        return
    except (httpx.RequestError, ValueError, AttributeError) as exc:
        # Keep the token-bearing URL out of logs; the exception type is sufficient
        # to distinguish network failures from Telegram API responses.
        print(f"Không đọc được lệnh Telegram ({type(exc).__name__}), sẽ thử lại.")
        return

    for update in updates:
        message = update.get("message") or update.get("edited_message") or {}
        chat = message.get("chat") or {}
        text = message.get("text")
        if chat.get("id") is not None and isinstance(text, str) and text.startswith("/"):
            handle_command(db, client, endpoint, str(chat["id"]), text, str(chat.get("type", "private")))
        db.execute(
            """
            INSERT INTO telegram_bot_state (id, last_update_id)
            VALUES (true, %s)
            ON CONFLICT (id) DO UPDATE SET last_update_id = GREATEST(
                telegram_bot_state.last_update_id, EXCLUDED.last_update_id
            )
            """,
            (update["update_id"],),
        )


def format_alert(alert) -> str:
    heading = "Cảnh báo giá" if alert["kind"] == "price_change" else "Cảnh báo tồn kho / nguồn cung"
    detail = alert["detail"]
    if not detail:
        detail = (
            f"Còn {alert['stock_qty']} linh kiện lúc phát hiện."
            if alert["stock_qty"] is not None
            else f"Còn hàng tại {alert['shops_in_stock']} cửa hàng lúc phát hiện."
        )
    return (
        f"{heading}: {alert['mpn']}\n"
        f"{alert['supplier']} · {alert['region']}\n"
        f"{detail}\n"
        "https://dashboard.kyvydev.software"
    )


def deliver_next(db, client: httpx.Client, endpoint: str, default_chat_id: str) -> bool:
    with db.transaction():
        alert = db.execute(
            """
            SELECT mpn, supplier, region, currency, collected_at, detected_at,
                   stock_qty, shops_in_stock, kind, detail
            FROM stock_alerts
            WHERE telegram_pending
            ORDER BY detected_at
            LIMIT 1
            FOR UPDATE SKIP LOCKED
            """
        ).fetchone()
        if alert is None:
            return False

        recipients = db.execute(
            """
            SELECT chat_id FROM telegram_subscriptions
            WHERE mpn = %(mpn)s AND created_at <= %(detected_at)s
            UNION SELECT %(default_chat_id)s WHERE %(default_chat_id)s <> ''
            ORDER BY chat_id
            """,
            {**alert, "default_chat_id": default_chat_id},
        ).fetchall()
        recipient_ids = [recipient["chat_id"] for recipient in recipients]
        if not recipient_ids:
            db.execute(
                """
                UPDATE stock_alerts SET telegram_pending = false
                WHERE mpn = %(mpn)s AND supplier = %(supplier)s AND region = %(region)s
                  AND currency = %(currency)s AND collected_at = %(collected_at)s AND kind = %(kind)s
                """,
                alert,
            )
            return True

        delivered = db.execute(
            """
            SELECT chat_id FROM telegram_deliveries
            WHERE mpn = %(mpn)s AND supplier = %(supplier)s AND region = %(region)s
              AND currency = %(currency)s AND collected_at = %(collected_at)s AND kind = %(kind)s
            """,
            alert,
        ).fetchall()
        sent_to = {row["chat_id"] for row in delivered}
        pending_recipients = [chat_id for chat_id in recipient_ids if chat_id not in sent_to]
        if not pending_recipients:
            db.execute(
                """
                UPDATE stock_alerts SET telegram_pending = false, telegram_sent_at = now()
                WHERE mpn = %(mpn)s AND supplier = %(supplier)s AND region = %(region)s
                  AND currency = %(currency)s AND collected_at = %(collected_at)s AND kind = %(kind)s
                """,
                alert,
            )
            return True

        chat_id = pending_recipients[0]
        if not send_message(client, endpoint, chat_id, format_alert(alert)):
            return False
        db.execute(
            """
            INSERT INTO telegram_deliveries (mpn, supplier, region, currency, collected_at, kind, chat_id)
            VALUES (%(mpn)s, %(supplier)s, %(region)s, %(currency)s, %(collected_at)s, %(kind)s, %(chat_id)s)
            ON CONFLICT DO NOTHING
            """,
            {**alert, "chat_id": chat_id},
        )
    print("Đã gửi một cảnh báo Telegram cho một chat theo dõi.")
    return True


def main() -> None:
    token = os.environ.get("TELEGRAM_BOT_TOKEN", "").strip()
    default_chat_id = os.environ.get("TELEGRAM_CHAT_ID", "").strip()
    if not token:
        raise SystemExit("Cần cấu hình TELEGRAM_BOT_TOKEN.")

    endpoint = f"https://api.telegram.org/bot{token}/sendMessage"
    with httpx.Client(timeout=10) as client:
        while True:
            try:
                with psycopg.connect(
                    host="db", dbname="market", user="market", connect_timeout=3,
                    row_factory=dict_row, autocommit=True,
                ) as db:
                    while True:
                        process_updates(db, client, endpoint, token)
                        if not deliver_next(db, client, endpoint, default_chat_id):
                            time.sleep(5)
            except psycopg.Error:
                print("Chưa đọc hoặc cập nhật được cơ sở dữ liệu Telegram. Sẽ thử lại.")
                time.sleep(15)


if __name__ == "__main__":
    main()
