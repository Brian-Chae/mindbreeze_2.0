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


def test_production_sample_is_private_to_members_and_coaches(monkeypatch, tmp_path):
    app = FastAPI()
    app.include_router(me_reports.router)
    client = TestClient(app)
    url = '/me/reports/samples/bodycare'
    monkeypatch.setattr(settings, 'environment', 'production')
    monkeypatch.setattr(me_reports, 'PRODUCTION_SAMPLE_DIR', tmp_path)
    assert client.get(url).status_code == 401
    app.dependency_overrides[get_current_user] = lambda: {'role': 'client'}
    assert client.get(url).status_code == 404
    (tmp_path / 'bodycare.json').write_text('{"sample":true}')
    for role in ('client', 'counselor', 'admin', 'org_admin', 'unknown'):
        app.dependency_overrides[get_current_user] = lambda: {'id': 'demo', 'role': role}
        response = client.get(url)
        if role in ('client', 'counselor'):
            assert response.status_code == 200 and response.json() == {'sample': True}
            assert response.headers['cache-control'] == 'private, no-store'
        else:
            assert response.status_code == 404
    monkeypatch.setattr(settings, 'environment', 'staging')
    app.dependency_overrides[get_current_user] = lambda: {'role': 'client'}
    assert client.get(url).status_code == 404
