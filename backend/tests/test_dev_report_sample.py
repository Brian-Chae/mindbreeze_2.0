from fastapi import FastAPI
from fastapi.testclient import TestClient

from app.api.deps import get_current_user
from app.api.v1 import me_reports
from app.config import settings


def test_sample_requires_dev_and_authorized_account(monkeypatch, tmp_path):
    app = FastAPI()
    app.include_router(me_reports.router)
    client = TestClient(app)
    url = '/me/reports/samples/bodycare'
    monkeypatch.setattr(settings, 'environment', 'development')
    assert client.get(url).status_code == 401
    monkeypatch.setattr(me_reports, 'SAMPLE_DIR', tmp_path)
    app.dependency_overrides[get_current_user] = lambda: {'id': 'demo'}
    assert client.get(url).status_code == 404
    (tmp_path / 'accounts').write_text('demo2\n')
    (tmp_path / 'bodycare.json').write_text('{}')
    assert client.get(url).status_code == 404
    (tmp_path / 'accounts').write_text('demo\n')
    response = client.get(url)
    assert response.status_code == 200 and response.json() == {}
    assert 'no-store' in response.headers['cache-control']
    monkeypatch.setattr(settings, 'environment', 'production')
    assert client.get(url).status_code == 404
