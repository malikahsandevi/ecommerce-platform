// Page Management (Settings → Page Management): save round-trip,
// public config serves only enabled promos, invalid values cleaned.
const { api, seedIds, bearer, staffLogin } = require('./helpers');

const PW = () => seedIds().password;
let sa;
beforeAll(async () => {
    sa = await staffLogin('sa@test.local', PW());
});

test('pageManagement save persists and public config filters promos', async () => {
    const save = await api().put('/api/settings/').set(bearer(sa)).send({
        securityPassword: PW(),
        pageManagement: {
            announcement: { enabled: true, mode: 'custom', text: 'Sale live', link: '/shop', style: 'dark' },
            promos: [
                { id: 'p1', template: 'gradient', title: 'Visible', subtitle: 'Sub', ctaText: 'Shop', ctaLink: '/shop', placement: 'below-hero', enabled: true, order: 0 },
                { id: 'p2', template: 'bogus', title: 'Hidden', subtitle: '', ctaText: '', ctaLink: 'javascript:alert(1)', placement: 'nowhere', enabled: false, order: 1 },
            ],
            sections: [
                { id: 'brands', enabled: false, order: 0 },
                { id: 'hero', enabled: true, order: 1 },
                { id: 'bogus-section', enabled: true, order: 2 },
            ],
            hero: { title: 'Custom hero', subtitle: '', ctaText: '', ctaLink: '' },
            newsletter: { enabled: true, title: '', text: '' },
            dealsTitle: 'Today only',
        },
    });
    expect(save.status).toBe(200);
    expect(save.body.pageManagement.announcement.text).toBe('Sale live');
    expect(save.body.pageManagement.sections.map((s) => s.id)).toEqual(['brands', 'hero']);

    const config = await api().get('/api/storefront/config');
    expect(config.status).toBe(200);
    expect(config.body.pageManagement.announcement.mode).toBe('custom');
    expect(config.body.pageManagement.promos.map((p) => p.id)).toEqual(['p1']);
    expect(config.body.pageManagement.dealsTitle).toBe('Today only');
    expect(config.body.pageManagement.hero.title).toBe('Custom hero');
});
