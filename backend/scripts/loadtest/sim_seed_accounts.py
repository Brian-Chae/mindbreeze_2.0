"""부하 시험용 가상 회원 계정 sim01~simNN@test.com 시드 (SDD-304, dev 한정).

비밀번호는 환경변수 SIM_PW 로만 받는다(출력 금지). dev RDS·로컬 DB 외에는 거부한다.
멱등: 이미 있으면 비밀번호·상태만 맞춘다. 메일 발송 없음.
사용(서버 backend 디렉터리, .env.dev 로드된 상태): SIM_PW=... python scripts/loadtest/sim_seed_accounts.py [--count 40]
"""
import argparse
import os
import sys
import uuid
from datetime import datetime, timezone
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent.parent))
sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

from app.config import settings  # noqa: E402
from app.core.security import hash_password  # noqa: E402
from app.models.onboarding_progress import OnboardingProgress  # noqa: E402
from app.models.user import User  # noqa: E402
from seed_test_accounts import require_dev_database  # noqa: E402


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--count", type=int, default=40)
    args = ap.parse_args()
    pw = os.environ.get("SIM_PW")
    if not pw:
        sys.exit("환경변수 SIM_PW 필요")
    try:
        require_dev_database(settings.environment, settings.database_url)
    except ValueError as exc:
        sys.exit(str(exc))
    from app.core.database import SessionLocal

    db = SessionLocal()
    created = updated = 0
    try:
        h = hash_password(pw)
        for i in range(1, args.count + 1):
            email = f"sim{i:02d}@test.com"
            u = db.query(User).filter(User.email == email).first()
            if u is None:
                u = User(id=uuid.uuid4(), email=email, password_hash=h, name=f"시뮬{i:02d}", role="client",
                         status="active", verified_tier="email")
                db.add(u)
                db.flush()
                created += 1
            else:
                if u.role != "client":
                    raise SystemExit(f"{email} 기존 역할 확인 필요")
                u.password_hash = h
                u.status = "active"
                updated += 1
            if not db.query(OnboardingProgress).filter(OnboardingProgress.user_id == u.id).first():
                db.add(OnboardingProgress(user_id=u.id, current_step=1, completed=True,
                                          completed_at=datetime.now(timezone.utc), steps={}))
        db.commit()
    except Exception:
        db.rollback()
        raise
    finally:
        db.close()
    print(f"seed 완료: 생성 {created}, 갱신 {updated}")


if __name__ == "__main__":
    main()
