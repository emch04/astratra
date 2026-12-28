const { cleanHtml, signHtml } = require('../src/html');

function generatorMetaValues(html) {
  const stripped = String(html)
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, '');
  const values = [];
  for (const match of stripped.matchAll(/<meta\b([^>]*)>/gi)) {
    const attrs = match[1];
    if (!/(?:^|\s)name\s*=\s*(?:"generator"|'generator'|generator(?=$|[\s/>]))/i.test(attrs)) continue;
    const content = attrs.match(/(?:^|\s)content\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s/>]+))/i);
    values.push(content ? (content[1] ?? content[2] ?? content[3] ?? '') : '');
  }
  return values;
}

describe('cleanHtml et signHtml — balise <meta name="generator">', () => {
  test('ajoute <meta name="generator" content="Astratra"> dans <head>, une seule fois et sans version', () => {
    const html = cleanHtml(
      '<!doctype html><html><head><meta charset="utf-8"><title>Accueil</title></head><body>Bonjour</body></html>',
      { origin: 'http://127.0.0.1:5173', siteUrl: 'https://example.com' }
    );

    expect(html).toContain('<meta name="generator" content="Astratra">');
    expect(generatorMetaValues(html)).toEqual(['Astratra']);
    expect(generatorMetaValues(html)[0]).not.toMatch(/\d/);
    expect(html.indexOf('<meta name="generator" content="Astratra">')).toBeLessThan(html.indexOf('</head>'));

    // Un second passage ne double jamais la balise.
    const twice = cleanHtml(html, { origin: 'http://127.0.0.1:5173', siteUrl: 'https://example.com' });
    expect(generatorMetaValues(twice)).toEqual(['Astratra']);

    // signHtml signe aussi le shell SPA sans marquer data-astratra-prerendered.
    expect(typeof signHtml).toBe('function');
    const shell = signHtml('<!doctype html><html><head><meta charset="utf-8"></head><body><div id="root"></div></body></html>');
    expect(generatorMetaValues(shell)).toEqual(['Astratra']);
    expect(shell).not.toContain('data-astratra-prerendered');
  });

  test('garde une balise generator posée par l\'application et ajoute Astratra à côté', () => {
    const appTagged = '<html><head><meta name="generator" content="MonStudio"><title>Page</title></head><body></body></html>';
    const html = cleanHtml(appTagged, { origin: 'http://127.0.0.1:5173', siteUrl: 'https://example.com' });

    expect(generatorMetaValues(html)).toEqual(['MonStudio', 'Astratra']);
    expect(html).toContain('<meta name="generator" content="MonStudio">');
    expect(html).toContain('<meta name="generator" content="Astratra">');
    expect(html.indexOf('<meta name="generator" content="Astratra">')).toBeLessThan(html.indexOf('</head>'));
  });

  test('n\'ajoute rien si une balise generator présente dit déjà Humalis ou Astratra', () => {
    const humalisVariants = [
      '<html><head><meta name="generator" content="Humalis"><title>Page</title></head><body></body></html>',
      '<html><head><meta content="Humalis" name="generator" /><title>Page</title></head><body></body></html>',
      "<html><head><meta NAME='Generator' content='Humalis'><title>Page</title></head><body></body></html>",
      '<html><head><meta name=generator content=Humalis><title>Page</title></head><body></body></html>'
    ];

    for (const sample of humalisVariants) {
      const html = cleanHtml(sample, { origin: 'http://127.0.0.1:5173', siteUrl: 'https://example.com' });
      expect(generatorMetaValues(html)).toEqual(['Humalis']);
      expect(html).not.toContain('content="Astratra"');
    }

    const astratraVariants = [
      '<html><head><meta name="generator" content="Astratra"><title>Page</title></head><body></body></html>',
      "<html><head><meta content='Astratra' NAME='generator' /><title>Page</title></head><body></body></html>"
    ];

    for (const sample of astratraVariants) {
      const html = cleanHtml(sample, { origin: 'http://127.0.0.1:5173', siteUrl: 'https://example.com' });
      expect(generatorMetaValues(html)).toEqual(['Astratra']);
    }

    const combined = '<html><head><meta name="generator" content="MonStudio"><meta name="generator" content="Humalis"></head><body></body></html>';
    expect(generatorMetaValues(cleanHtml(combined, { origin: 'http://127.0.0.1:5173', siteUrl: 'https://example.com' })))
      .toEqual(['MonStudio', 'Humalis']);
  });

  test('ne confond pas un commentaire ou un autre attribut avec une balise generator Humalis/Astratra', () => {
    const sample = '<html><head><!-- <meta name="generator" content="Humalis"> --><meta name="generator-hint" content="Humalis"><title>Page</title></head><body></body></html>';
    const html = cleanHtml(sample, { origin: 'http://127.0.0.1:5173', siteUrl: 'https://example.com' });
    expect(generatorMetaValues(html)).toEqual(['Astratra']);
  });

  test('un script en ligne qui écrit « </head> » n\'est pas modifié, et la balise va dans le vrai en-tête', () => {
    const script = '<script>document.title = "</head>";</script>';
    const html = signHtml(`<!doctype html><html><head>${script}<title>Page</title></head><body></body></html>`);
    expect(html).toContain(script);
    expect(html).toContain('<title>Page</title><meta name="generator" content="Astratra"></head>');
  });

  test('un commentaire qui contient « </head> » ne reçoit pas la balise', () => {
    const html = signHtml('<!doctype html><html><head><!-- fin : </head> --><title>Page</title></head><body></body></html>');
    expect(html).toContain('<!-- fin : </head> -->');
    expect(generatorMetaValues(html)).toEqual(['Astratra']);
  });

  test('sans en-tête écrit, un script du corps qui contient « <head> » n\'est pas modifié', () => {
    const script = '<script>const modele = "<head>";</script>';
    const html = signHtml(`<!doctype html><html><body>${script}</body></html>`);
    expect(html).toContain(script);
    expect(html).toContain('<meta name="generator" content="Astratra"><body>');
  });

  test('n\'est jamais désactivable par option ni par variable d\'environnement', () => {
    const savedEnv = {
      NO_GENERATOR: process.env.NO_GENERATOR,
      ASTRATRA_GENERATOR: process.env.ASTRATRA_GENERATOR,
      ASTRATRA_NO_SIGNATURE: process.env.ASTRATRA_NO_SIGNATURE
    };
    process.env.NO_GENERATOR = '1';
    process.env.ASTRATRA_GENERATOR = 'false';
    process.env.ASTRATRA_NO_SIGNATURE = '1';

    try {
      const html = cleanHtml(
        '<html><head><title>Toujours signé</title></head><body>Contenu</body></html>',
        { origin: 'http://127.0.0.1:5173', siteUrl: 'https://example.com', generator: false, signature: false }
      );
      expect(generatorMetaValues(html)).toEqual(['Astratra']);

      const shell = signHtml('<html><head><title>Shell</title></head><body></body></html>', { generator: false });
      expect(generatorMetaValues(shell)).toEqual(['Astratra']);
    } finally {
      for (const [key, value] of Object.entries(savedEnv)) {
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
      }
    }
  });
});
