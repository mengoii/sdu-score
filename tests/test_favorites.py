from tests.conftest import AIDAR, DANA


def test_favorites_require_login(client):
    assert client.get("/favorites").status_code == 401
    assert client.put("/favorites/1").status_code == 401
    assert client.delete("/favorites/1").status_code == 401


def test_each_account_controls_its_own_favorites(client):
    assert client.put("/favorites/999999", headers=AIDAR).status_code == 404
    for _ in range(2):
        assert client.put("/favorites/1", headers=AIDAR).status_code == 204
    assert client.get("/favorites", headers=DANA).json() == []
    assert client.delete("/favorites/1", headers=DANA).status_code == 204
    matches = client.get("/favorites", headers=AIDAR).json()
    assert [match["id"] for match in matches] == [1]
    assert matches[0]["home_team_name"]
    assert client.put("/favorites/1", headers=DANA).status_code == 204
    for _ in range(2):
        assert client.delete("/favorites/1", headers=AIDAR).status_code == 204
    assert client.get("/favorites", headers=AIDAR).json() == []
    assert [m["id"] for m in client.get("/favorites", headers=DANA).json()] == [1]
