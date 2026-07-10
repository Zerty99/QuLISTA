# QuLISTA — test na komputerze roboczym

## Start

1. Otworz folder `QuLISTA-portable`.
2. Uruchom `START-LOCAL.bat`.
3. Otworz w przegladarce:

```text
http://localhost:3000
```

4. Zaloguj sie w SISU normalnie, przez skanowanie kodu kreskowego.

## Ustawienia API

1. W QuLISTA otworz zakladke `Nалаштування`.
2. `FFM Center Code` ustaw na:

```text
ZARAPOL
```

3. `API URL template` ustaw na:

```text
https://sisuapi.inditex.com/sorting-ptl-api/v1/sorting/detail/{PTL}
```

## Pobranie Bearer Token

1. Kliknij w QuLISTA:

```text
Код авторизації
```

2. Otworzy sie zakladka SISU, a kod zostanie skopiowany do schowka.
3. W zakladce SISU nacisnij `F12`.
4. Przejdz do `Console`.
5. Wklej kod przez `Ctrl + V`.
6. Nacisnij `Enter`.
7. Jezeli token zostanie znaleziony, `Bearer ...` zostanie skopiowany do schowka.
8. Wroc do QuLISTA.
9. Wklej token w pole `Bearer Token (JWT)`.
10. Kliknij `Зберегти API`.

## Test API

Kliknij:

```text
Тест API
```

Poprawny wynik wyglada mniej wiecej tak:

```text
OK PTL001A: status=..., QU=..., qty=.../..., users=pz...
```

Znaczenie wyniku:

- `users=pz...` — dobrze, QuLISTA widzi sorterow/POZ.
- `users=—`, ale widac `QU`, `MSD`, `qty` — API dziala, ale parser trzeba dopasowac do pola z uzytkownikami.
- `HTTP 401` — token wygasl albo zostal skopiowany niepoprawnie.
- `HTTP 403` — problem z uprawnieniami, `ffmcentercode` albo dostepem do API.
- `timeout`, `502`, `DNS` — prawdopodobnie siec lub Windows blokuje dostep Node.js do `sisuapi.inditex.com`.

## Jezeli cos nie dziala

W zakladce `Nалаштування` kliknij:

```text
Логи
```

oraz:

```text
Диагностика
```

Zapisz oba pliki. Na ich podstawie mozna sprawdzic:

- czy serwer dziala;
- czy dane zapisuja sie do folderu `data`;
- jaki byl status odpowiedzi SISU API;
- ktory PTL nie dziala;
- czy wystapil timeout, 401, 403 lub blad proxy.

Tokeny Bearer/JWT sa maskowane w logach.

## Bardzo wazne: JSON Response

Jezeli `Тест API` dziala, dobrze jest skopiowac jeden prawdziwy JSON z SISU:

1. W SISU nacisnij `F12`.
2. Przejdz do `Network`.
3. Znajdz request podobny do:

```text
/sorting-ptl-api/v1/sorting/detail/PTL...
```

4. Otworz zakladke `Response`.
5. Skopiuj caly JSON.

Nie kopiuj tokena ani headers. Potrzebny jest tylko JSON z `Response`.

Ten JSON pozwala dokladnie ustawic parser dla:

- PTL;
- QU;
- MSD;
- ostatniego ruchu;
- POZ / sorterow;
- ilosci posortowanej i calkowitej;
- statusu.
