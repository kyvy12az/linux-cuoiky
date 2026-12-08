import os
import time

import httpx
import psycopg
from psycopg.rows import dict_row


def deliver_next(db, client: httpx.Client, endpoint: str, chat_id: str) -> bool:
    with db.transaction():
        alert = db.execute(
            """
            SELECT mpn, supplier, region, currency, collected_at, stock_qty, kind, detail
            FROM stock_alerts
            WHERE telegram_pending
            ORDER BY detected_at
            LIMIT 1
            FOR UPDATE SKIP LOCKED
            """
        ).fetchone()
        if alert is None:
            return False

        heading = "Cảnh báo giá" if alert["kind"] == "price_change" else "Cảnh báo tồn kho"
        detail = alert["detail"] or f"Còn {alert['stock_qty']} linh kiện lúc phát hiện."
        text = (
            f"{heading}: {alert['mpn']}\n"
            f"{alert['supplier']} · {alert['region']}\n"
            f"{detail}\n"
            "https://dashboard.kyvydev.software"
        )
        try:
            response = client.post(endpoint, json={"chat_id": chat_id, "text": text})
            response.raise_for_status()
            if response.json().get("ok") is not True:
                raise ValueError("Unsuccessful response")
        except (httpx.HTTPError, ValueError, AttributeError):
            # HTTP client errors can contain the token in the request URL.
            print("Telegram chưa xác nhận gửi tin. Cảnh báo vẫn đang chờ.")
            return False

        db.execute(
            """
            UPDATE stock_alerts
            SET telegram_pending = false, telegram_sent_at = now()
            WHERE mpn = %(mpn)s AND supplier = %(supplier)s AND region = %(region)s
              AND currency = %(currency)s AND collected_at = %(collected_at)s AND kind = %(kind)s
            """,
            alert,
        )
    print("Đã gửi một cảnh báo Telegram.")
    return True


def main() -> None:
    token = os.environ.get("TELEGRAM_BOT_TOKEN", "").strip()
    chat_id = os.environ.get("TELEGRAM_CHAT_ID", "").strip()
    if not token or not chat_id:
        raise SystemExit("Cần cấu hình TELEGRAM_BOT_TOKEN và TELEGRAM_CHAT_ID.")

    endpoint = f"https://api.telegram.org/bot{token}/sendMessage"
    with httpx.Client(timeout=10) as client:
        while True:
            try:
                with psycopg.connect(
                    host="db", dbname="market", user="market", connect_timeout=3,
                    row_factory=dict_row, autocommit=True,
                ) as db:
                    while True:
                        if not deliver_next(db, client, endpoint, chat_id):
                            time.sleep(15)
            except psycopg.Error:
                print("Chưa đọc hoặc cập nhật được hàng đợi Telegram. Sẽ thử lại.")
                time.sleep(15)


if __name__ == "__main__":
    main()
