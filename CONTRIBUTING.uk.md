# Як долучитися до EinHole

[English](CONTRIBUTING.md) · [Запуск EinHole](README.uk.md)

## В Orca

**EinHole → main → чат агента → опишіть бажаний результат.**
Наприклад, «На телефоні кнопка паузи перекриває сцену. Зроби її доступною
в обох орієнтаціях».

Для запитання достатньо цього чату. Для змін [агент](AGENTS.md) створює
окрему робочу копію й повертає посилання на пулреквест і
[демо](https://einhole-demo.web.app/). Стан публікації видно в
[GitHub Actions][runs]. Публікувати вручну не потрібно.

## Вручну

Якщо у вас немає прав на запис, створіть форк репозиторію. Почніть з нової
гілки від актуальної версії `main`. Зосередьтеся на одній проблемі.
[GitHub flow][flow]

## Де вносити зміни

- [Головний цикл](src/main.ts) завантажує [сцени](src/scenes/presets.ts)
  і передає рендереру стан симуляції.
  [Програвач](src/audio/music.ts) зупиняється й продовжує разом зі сценою.
- [Фізичний рушій](src/physics/engine.ts) обчислює рух тіл і частинок.
  [Тести](src/physics/physics.test.ts) перевіряють результати обчислень.
- [Рендерер](src/render/pipeline.ts) відтворює сцену за допомогою WebGL 2
  і [шейдерів](src/render/shaders). [Газ](src/render/gas/gasLayer.ts) може
  використовувати WebGPU.
- [Контролери](src/controls) керують камерою та обробляють дії вказівника.
  [Панель](src/ui/hud.ts) обробляє натискання кнопок і клавіш та показує дані; [повзунки й перемикачі](src/ui/settingsControls.ts) — окремий модуль.

## Як перевірити зміни

Використовуйте [Node.js 24 LTS][node] і npm. Виконайте [`npm ci`][ci] після
клонування або зміни `package-lock.json`. Перевірка встановлює Chromium локально.
Якщо версія Node відрізняється від `.nvmrc`, її завантажить `npm exec`.

```sh
npm run gate
```

Це та сама перевірка, яку запускає пулреквест. Вона зберігає знімки екрана
комп’ютера й телефона в `shots/`.

Якщо змінюєте документацію, оновіть обидві мовні версії. Запустіть
[markdownlint][lint] і виправте виявлені помилки.

```sh
npx --yes markdownlint-cli2@0.25.0 "*.md" ".github/**/*.md"
```

Для оновлення залежностей порівняйте версії за допомогою
[`npm outdated`][outdated]. Запустіть [`npm audit`][audit] до й після оновлення.
Додайте зміни до `package-lock.json`, вкажіть попередні й нові версії та
опишіть, як змінилися результати аудиту.

## Як відкрити пулреквест

Надішліть гілку на GitHub і виберіть `main` як цільову гілку. Опишіть кроки
для відтворення змін, додайте посилання на пов’язану задачу, якщо вона є.
Вкажіть команди, результати та пропущені перевірки. Для візуальних змін
додайте знімки тієї самої сцени до й після змін.

[runs]: https://github.com/Einshteinnn2/EinHole/actions/workflows/demo.yml
[flow]: https://docs.github.com/en/get-started/using-github/github-flow
[node]: https://nodejs.org/en/about/previous-releases
[ci]: https://docs.npmjs.com/cli/v11/commands/npm-ci/
[lint]: https://github.com/DavidAnson/markdownlint-cli2
[outdated]: https://docs.npmjs.com/cli/v11/commands/npm-outdated/
[audit]: https://docs.npmjs.com/cli/v11/commands/npm-audit/
