import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { Award, ChevronLeft, ChevronRight, Clock, ExternalLink, LayoutGrid, MapPin, MessageCircle, Package, Phone, ShieldCheck, Truck, Users, Mail } from 'lucide-react';
import type { Item, ItemGroup } from '../../constants/models';
import type { BusinessInfo } from './useStorefront';
import type { CategoryGroupsData, FactIcon, HeroData, HeroSlide, StoreButton, StoreSection } from './storePage.types';
import { HERO_DEFAULT_INTERVAL, heroSlides } from './storePage.types';
import { CategoryCard, CategoryTile, Photo, btnClass } from './StoreUI';
import { categorySlug, formatPhone, getItemImages, getItemThumbsWithFallback, itemInGroup, normalizeUrl, whatsappUrl } from './storefront.utils';

const cx = (...c: (string | false | null | undefined)[]) => c.filter(Boolean).join(' ');

export interface SectionContext {
    groups: ItemGroup[];
    liveItems: Item[];
    pinnedCategoryIds: Set<string>;
    business: BusinessInfo;
    categoryHref: (slug: string) => string;
    /** Renders the pinned-products rail cards (needs the cart, so the page supplies it). */
    renderPinnedCards: () => React.ReactNode[];
    /** Builder preview: links don't navigate. */
    preview?: boolean;
    /** Simple layout: categories render as collage cards instead of round tiles. */
    simple?: boolean;
}

const FACT_ICONS: Record<FactIcon, React.ElementType> = { award: Award, package: Package, truck: Truck, users: Users, shield: ShieldCheck, clock: Clock };

const businessAddress = (b: BusinessInfo) => [b.streetAddress, b.city, b.state && b.postalCode ? `${b.state} ${b.postalCode}` : b.state || b.postalCode].filter(Boolean).join(', ');

const SectionHead: React.FC<{ title?: string; text?: string; right?: React.ReactNode; small?: boolean }> = ({ title, text, right, small }) => (
    (title || right) ? (
        <div className={cx('flex items-end justify-between gap-4', small ? 'mb-3 sf-md:mb-4' : 'mb-4 sf-md:mb-6')}>
            <div className="min-w-0">
                {title && <h2 className={cx('text-balance font-semibold tracking-tight text-slate-900', small ? 'text-lg sf-md:text-xl' : 'text-xl sf-md:text-2xl')}>{title}</h2>}
                {text && <p className="mt-1 max-w-[60ch] text-sm text-slate-600 sf-md:text-[15px] sf-md:leading-6">{text}</p>}
            </div>
            {right}
        </div>
    ) : null
);

/** A Store page button: where it goes. */
const StoreBtn: React.FC<{ button: StoreButton; variant: 'primary' | 'secondary' | 'whatsapp'; ctx: SectionContext; size?: 'sm' | 'md' | 'lg'; block?: boolean; className?: string }> = ({ button, variant, ctx, size = 'md', block, className }) => {
    const { link } = button;
    const cls = cx(btnClass(link.kind === 'whatsapp' && variant !== 'primary' ? 'whatsapp' : variant, size, block), className);
    const icon = link.kind === 'whatsapp' ? <MessageCircle className="size-4" /> : link.kind === 'call' ? <Phone className="size-4" /> : link.kind === 'categories' ? <LayoutGrid className="size-4" /> : link.kind === 'url' ? <ExternalLink className="size-4" /> : null;
    if (ctx.preview) return <span className={cls}>{icon}{button.label}</span>;
    if (link.kind === 'categories') {
        return <a href="#categories" className={cls} onClick={(e) => { e.preventDefault(); document.getElementById('categories')?.scrollIntoView({ behavior: 'smooth' }); }}>{icon}{button.label}</a>;
    }
    if (link.kind === 'category') {
        const g = ctx.groups.find((x) => x.id === link.groupId);
        return g ? <Link to={ctx.categoryHref(categorySlug(g))} className={cls}>{icon}{button.label}</Link> : null;
    }
    if (link.kind === 'whatsapp') {
        const href = whatsappUrl(ctx.business.whatsappNumber || ctx.business.phoneNumber, `Hi, I found your shop ${ctx.business.businessName || ''} online.`);
        return href ? <a href={href} target="_blank" rel="noopener noreferrer" className={cls}>{icon}{button.label}</a> : null;
    }
    if (link.kind === 'url') {
        const href = normalizeUrl(link.url);
        return href ? <a href={href} target="_blank" rel="noopener noreferrer" className={cls}>{icon}{button.label}</a> : null;
    }
    const phone = (ctx.business.phoneNumber || '').replace(/\D/g, '');
    return phone ? <a href={`tel:${phone}`} className={cls}>{icon}{button.label}</a> : null;
};

// ── Categories: every category with a live product, in the owner's groups ──
export interface DisplayGroup { id: string; name: string; categories: ItemGroup[] }

/** Owner's groups first; categories in no group go last under "More categories". Pinned come first in each. */
export const groupCategories = (
    ownerGroups: CategoryGroupsData['groups'] | undefined,
    groups: ItemGroup[],
    liveItems: Item[],
    pinnedCategoryIds: Set<string>,
): DisplayGroup[] => {
    const visible = groups.filter((g) => g.id && g.name.toLowerCase().trim() !== 'uncategorized' && liveItems.some((i) => itemInGroup(i, g.id!)));
    const byId = new Map(visible.map((g) => [g.id!, g]));
    const pinnedFirst = (list: ItemGroup[]) => [...list].sort((a, b) => Number(pinnedCategoryIds.has(b.id!)) - Number(pinnedCategoryIds.has(a.id!)));
    const used = new Set<string>();
    const out: DisplayGroup[] = [];
    (ownerGroups || []).forEach((grp) => {
        const cats = grp.categoryIds.map((id) => byId.get(id)).filter((g): g is ItemGroup => !!g && !used.has(g.id!));
        cats.forEach((c) => used.add(c.id!));
        if (cats.length) out.push({ id: grp.id, name: grp.name || 'Categories', categories: pinnedFirst(cats) });
    });
    const rest = visible.filter((g) => !used.has(g.id!)).sort((a, b) => a.name.localeCompare(b.name));
    if (rest.length) out.push({ id: '__more', name: out.length ? 'More categories' : 'Shop by category', categories: pinnedFirst(rest) });
    return out;
};

const CategoriesSection: React.FC<{ data: CategoryGroupsData; ctx: SectionContext }> = ({ data, ctx }) => {
    const groups = useMemo(() => groupCategories(data.groups, ctx.groups, ctx.liveItems, ctx.pinnedCategoryIds),
        [data.groups, ctx.groups, ctx.liveItems, ctx.pinnedCategoryIds]);
    // Category photo, then any photo of its items (capped) — a broken link falls through to the next one
    const covers = (g: ItemGroup) =>
        [g.imageUrl, ...ctx.liveItems.filter((i) => itemInGroup(i, g.id!)).flatMap(getItemThumbsWithFallback)]
            .filter((u): u is string => !!u).slice(0, 12);
    // Simple layout: one photo per item, used only when the category has no photo of its own
    const itemShots = (g: ItemGroup) =>
        [...new Set(ctx.liveItems.filter((i) => itemInGroup(i, g.id!)).map((i) => getItemImages(i)[0])
            .filter((u): u is string => !!u))];
    const countOf = (g: ItemGroup) => ctx.liveItems.filter((i) => itemInGroup(i, g.id!)).length;
    if (!groups.length) return null;
    return (
        <section id="categories" className="scroll-mt-24 pt-4 sf-md:pt-10">
            {groups.map((g, gi) => (
                <div key={g.id} className={gi ? 'mt-8 sf-md:mt-10' : ''}>
                    {ctx.simple ? (
                        <div className="mb-3 text-center sf-md:mb-5">
                            <h2 className="text-lg font-semibold tracking-tight text-slate-900 sf-md:text-3xl">{g.name}</h2>
                            <span className="mx-auto mt-1.5 block h-[3px] w-10 rounded-full bg-sf-primary transition-all duration-500 sf-md:mt-2 sf-md:h-1 sf-md:w-16" aria-hidden />
                        </div>
                    ) : (
                        <SectionHead title={g.name} small />
                    )}
                    {ctx.simple ? (
                        <div className="grid grid-cols-2 gap-2.5 sf-sm:grid-cols-3 sf-md:grid-cols-4 sf-md:gap-4 sf-lg:grid-cols-5">
                            {g.categories.map((c, i) => (
                                <CategoryCard key={c.id} name={c.name} cover={c.imageUrl} images={itemShots(c)} count={countOf(c)} tone={i + gi} index={i}
                                    pinned={ctx.pinnedCategoryIds.has(c.id!)} to={ctx.preview ? '#' : ctx.categoryHref(categorySlug(c))} />
                            ))}
                        </div>
                    ) : (
                        <div className="grid grid-cols-4 gap-x-2.5 gap-y-3.5 sf-sm:grid-cols-6 sf-md:grid-cols-8 sf-md:gap-x-4 sf-md:gap-y-5 sf-lg:grid-cols-10">
                            {g.categories.map((c, i) => (
                                <CategoryTile key={c.id} name={c.name} images={covers(c)} tone={i + gi} to={ctx.preview ? '#' : ctx.categoryHref(categorySlug(c))} />
                            ))}
                        </div>
                    )}
                </div>
            ))}
        </section>
    );
};

const PinnedRail: React.FC<{ title: string; ctx: SectionContext }> = ({ title, ctx }) => {
    const ref = useRef<HTMLDivElement>(null);
    const cards = ctx.renderPinnedCards();
    if (!cards.length) return null;
    const scroll = (dir: number) => ref.current?.scrollBy({ left: dir * (ref.current.clientWidth - 120), behavior: 'smooth' });
    return (
        <section className="pt-8 sf-md:pt-12">
            <SectionHead title={title} small right={
                <div className="hidden gap-2 sf-md:flex">
                    <button type="button" aria-label="Scroll left" onClick={() => scroll(-1)} className={cx(btnClass('secondary'), 'w-10 px-0!')}><ChevronLeft className="size-4" /></button>
                    <button type="button" aria-label="Scroll right" onClick={() => scroll(1)} className={cx(btnClass('secondary'), 'w-10 px-0!')}><ChevronRight className="size-4" /></button>
                </div>
            } />
            <div ref={ref} className="-mr-4 grid snap-x auto-cols-[148px] grid-flow-col gap-2.5 overflow-x-auto pb-2 pr-4 [scrollbar-width:none] sf-md:mr-0 sf-md:auto-cols-[184px] sf-md:gap-3 sf-md:pr-0">
                {cards.map((c, i) => <div key={i} className="snap-start">{c}</div>)}
            </div>
        </section>
    );
};

// ── Hero slideshow: photos slide in turn behind a fixed heading and buttons ──
const prefersReducedMotion = () => typeof window !== 'undefined' && !!window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;

const useSlideshow = (count: number, seconds: number) => {
    const [index, setIndex] = useState(0);
    const [paused, setPaused] = useState(false);
    const touchX = useRef<number | null>(null);
    const at = count ? index % count : 0;
    const go = useCallback((i: number) => setIndex(((i % count) + count) % count), [count]);
    useEffect(() => {
        if (count < 2 || paused || prefersReducedMotion()) return;
        const t = window.setTimeout(() => setIndex((i) => (i + 1) % count), Math.max(2, seconds) * 1000);
        return () => window.clearTimeout(t);
    }, [at, count, paused, seconds]);
    // Pause while the shopper points at, focuses or touches the hero; swipe to change photo
    const handlers = count < 2 ? {} : {
        onMouseEnter: () => setPaused(true),
        onMouseLeave: () => setPaused(false),
        onFocus: () => setPaused(true),
        onBlur: () => setPaused(false),
        onTouchStart: (e: React.TouchEvent) => { touchX.current = e.touches[0].clientX; setPaused(true); },
        onTouchEnd: (e: React.TouchEvent) => {
            const start = touchX.current;
            touchX.current = null;
            setPaused(false);
            if (start == null) return;
            const dx = e.changedTouches[0].clientX - start;
            if (Math.abs(dx) > 40) go(at + (dx < 0 ? 1 : -1));
        },
    };
    return { index: at, go, handlers };
};

const SlideTrack: React.FC<{ slides: HeroSlide[]; index: number; alt: string }> = ({ slides, index, alt }) => (
    <div className="absolute inset-0 flex transition-transform duration-700 ease-out motion-reduce:transition-none" style={{ transform: `translateX(-${index * 100}%)` }}>
        {slides.length ? slides.map((s, i) => (
            <div key={s.id} aria-hidden={i !== index} className="h-full w-full shrink-0">
                <Photo src={s.url} alt={i === 0 ? alt : `${alt} photo ${i + 1}`} priority={i === 0} className="h-full w-full rounded-none" />
            </div>
        )) : <Photo alt={alt} className="h-full w-full shrink-0 rounded-none" />}
    </div>
);

const SlideControls: React.FC<{ count: number; index: number; go: (i: number) => void; className?: string }> = ({ count, index, go, className }) => (
    count < 2 ? null : (
        <div role="group" aria-label="Photo slideshow" className={cx('absolute z-10 flex items-center gap-1 rounded-sm bg-[rgba(20,12,6,0.45)] p-1 text-white backdrop-blur-sm', className)}>
            <button type="button" aria-label="Previous photo" onClick={() => go(index - 1)} className="grid size-8 place-items-center rounded-sm hover:bg-white/15"><ChevronLeft className="size-4" /></button>
            <div className="flex items-center gap-1.5 px-1">
                {Array.from({ length: count }, (_, i) => (
                    <button key={i} type="button" aria-label={`Show photo ${i + 1} of ${count}`} aria-current={i === index}
                        onClick={() => go(i)}
                        className={cx('h-2 rounded-sm transition-all', i === index ? 'w-5 bg-white' : 'w-2 bg-white/50 hover:bg-white/80')} />
                ))}
            </div>
            <button type="button" aria-label="Next photo" onClick={() => go(index + 1)} className="grid size-8 place-items-center rounded-sm hover:bg-white/15"><ChevronRight className="size-4" /></button>
        </div>
    )
);

const HeroSection: React.FC<{ data: HeroData; ctx: SectionContext }> = ({ data: d, ctx }) => {
    const slides = heroSlides(d);
    const { index, go, handlers } = useSlideshow(slides.length, d.interval ?? HERO_DEFAULT_INTERVAL);
    if (!d.heading && !slides.length) return null;
    const buttons = d.buttons.filter((x) => x.label.trim());
    const carousel = slides.length > 1 ? { 'aria-roledescription': 'carousel' } : {};
    if (d.layout === 'beside') {
        return (
            <section className="grid items-center gap-5 pt-4 sf-md:grid-cols-[5fr_6fr] sf-md:gap-10 sf-md:pt-10">
                <div {...carousel} {...handlers} className="relative aspect-[4/3] overflow-hidden rounded-sm sf-md:order-2">
                    <SlideTrack slides={slides} index={index} alt={d.heading} />
                    <SlideControls count={slides.length} index={index} go={go} className="bottom-3 right-3" />
                </div>
                <div>
                    <h1 className="text-balance text-[26px] font-semibold leading-[34px] tracking-tight text-slate-900 sf-md:text-[40px] sf-md:leading-[48px]">{d.heading}</h1>
                    {d.text && <p className="mt-2.5 max-w-[46ch] text-[15px] leading-6 text-slate-600 sf-md:mt-4 sf-md:text-base sf-md:leading-[26px]">{d.text}</p>}
                    {buttons.length > 0 && (
                        <div className="mt-5 grid gap-2 sf-sm:flex sf-md:mt-6 sf-md:gap-3">
                            {buttons.map((btn, i) => <StoreBtn key={i} button={btn} ctx={ctx} variant={i === 0 ? 'primary' : 'secondary'} size="lg" />)}
                        </div>
                    )}
                </div>
            </section>
        );
    }
    return (
        <section {...carousel} {...handlers} className="relative mt-4 aspect-square overflow-hidden rounded-sm sf-sm:aspect-[2/1] sf-md:mt-5 sf-md:aspect-[3/1]">
            <SlideTrack slides={slides} index={index} alt={d.heading} />
            <div className="absolute inset-0 flex flex-col justify-end bg-gradient-to-t from-[rgba(20,12,6,0.62)] via-[rgba(20,12,6,0.3)] to-transparent p-5 text-white sf-md:p-10">
                <h1 className="text-balance text-[26px] font-semibold leading-[34px] tracking-tight sf-md:text-[40px] sf-md:leading-[48px]">{d.heading}</h1>
                {d.text && <p className="mt-2 max-w-[46ch] text-sm leading-[22px] opacity-95 sf-md:mt-3 sf-md:text-base sf-md:leading-[26px]">{d.text}</p>}
                {buttons.length > 0 && (
                    <div className="mt-4 flex flex-wrap gap-2 sf-md:mt-6 sf-md:gap-3">
                        {buttons.map((btn, i) => (
                            <span key={i} className={i > 0 ? 'hidden sf-sm:contents' : 'contents'}>
                                <StoreBtn button={btn} ctx={ctx} variant={i === 0 ? 'primary' : 'secondary'} size="lg" className={i === 0 ? 'flex-1 sf-sm:flex-none' : ''} />
                            </span>
                        ))}
                    </div>
                )}
            </div>
            {/* Top-right on phones keeps clear of the full-width button; bottom-right on computers */}
            <SlideControls count={slides.length} index={index} go={go} className="right-3 top-3 sf-md:bottom-6 sf-md:right-6 sf-md:top-auto" />
        </section>
    );
};

const paragraphs = (text?: string) => (text || '').split(/\n\s*\n/).map((p) => p.trim()).filter(Boolean);

const Prose: React.FC<{ text?: string }> = ({ text }) => (
    <div className="max-w-[62ch] space-y-3 text-sm leading-[22px] text-slate-600 sf-md:text-base sf-md:leading-[26px]">
        {paragraphs(text).map((p, i) => {
            const lines = p.split('\n');
            if (lines.every((l) => /^\s*[-•]\s+/.test(l))) {
                return <ul key={i} className="list-disc space-y-1.5 pl-5">{lines.map((l, j) => <li key={j}>{l.replace(/^\s*[-•]\s+/, '')}</li>)}</ul>;
            }
            return <p key={i} className="whitespace-pre-line">{p}</p>;
        })}
    </div>
);

export const StoreSectionView: React.FC<{ section: StoreSection; ctx: SectionContext }> = ({ section, ctx }) => {
    if (section.hidden) return null;
    const b = ctx.business;

    switch (section.type) {
        case 'hero':
            return <HeroSection data={section.data} ctx={ctx} />;
        case 'banners': {
            const items = section.data.items.filter((x) => x.title.trim() || x.imageUrl);
            if (!items.length) return null;
            return (
                <section className="-mr-4 mt-3 grid auto-cols-[300px] grid-flow-col gap-2.5 overflow-x-auto pr-4 [scrollbar-width:none] sf-md:mr-0 sf-md:mt-4 sf-md:grid-flow-row sf-md:grid-cols-3 sf-md:gap-4 sf-md:pr-0">
                    {items.map((bn, i) => (
                        <div key={bn.id} className={cx('grid aspect-[2.1/1] grid-cols-[1.15fr_1fr] overflow-hidden rounded-sm border border-sf-line', ['bg-sf-photo-1', 'bg-sf-photo-2', 'bg-sf-photo-3'][i % 3])}>
                            <div className="grid content-center gap-0.5 px-4 py-3 sf-md:px-5">
                                <b className="line-clamp-2 text-base font-semibold leading-[22px] text-slate-900 sf-md:text-[17px]">{bn.title}</b>
                                {bn.text && <span className="line-clamp-2 text-[13px] leading-[19px] text-slate-600">{bn.text}</span>}
                                {bn.button.label && <StoreBtn button={bn.button} ctx={ctx} variant="secondary" size="sm" className="mt-2 justify-self-start" />}
                            </div>
                            <Photo src={bn.imageUrl} alt={bn.title} tone={i + 1} className="h-full rounded-none" />
                        </div>
                    ))}
                </section>
            );
        }
        case 'categoryGroups':
            return <CategoriesSection data={section.data} ctx={ctx} />;
        case 'products':
            return <PinnedRail title={section.data.title || 'Our picks'} ctx={ctx} />;
        case 'facts': {
            const items = section.data.items.filter((f) => f.title.trim());
            if (!items.length) return null;
            return (
                <section className="mt-8 grid grid-cols-2 gap-x-3 gap-y-4 rounded-sm border border-sf-line bg-white p-4 sf-md:mt-12 sf-md:grid-cols-4 sf-md:gap-4 sf-md:px-6 sf-md:py-5">
                    {items.map((f) => {
                        const Icon = FACT_ICONS[f.icon] ?? Award;
                        return (
                            <div key={f.id} className="flex min-w-0 items-start gap-3">
                                <Icon className="mt-0.5 size-6 shrink-0 text-sf-primary" aria-hidden />
                                <div className="min-w-0">
                                    <b className="block text-sm font-semibold leading-5 text-slate-900">{f.title}</b>
                                    {f.text && <span className="block text-xs leading-[18px] text-slate-500">{f.text}</span>}
                                </div>
                            </div>
                        );
                    })}
                </section>
            );
        }
        case 'imageText': {
            const d = section.data;
            if (!d.title && !d.paragraphs) return null;
            return (
                <section className="pt-10 sf-md:pt-16">
                    <div className="grid items-center gap-4 sf-md:grid-cols-2 sf-md:gap-10">
                        <Photo src={d.imageUrl} alt={d.title} tone={1} className={cx('aspect-[4/3]', d.flip && 'sf-md:order-2')} />
                        <div>
                            <SectionHead title={d.title} />
                            <Prose text={d.paragraphs} />
                            {d.button?.label && <div className="mt-5"><StoreBtn button={d.button} ctx={ctx} variant="secondary" /></div>}
                        </div>
                    </div>
                </section>
            );
        }
        case 'gallery': {
            const d = section.data;
            const imgs = d.images.slice(0, 9);
            if (!imgs.length) return null;
            return (
                <section className="pt-10 sf-md:pt-16">
                    <SectionHead title={d.title} text={d.text} />
                    <div className="grid grid-cols-2 gap-2 sf-md:h-[420px] sf-md:grid-cols-[2fr_1fr_1fr] sf-md:grid-rows-2 sf-md:gap-3">
                        {imgs.slice(0, 5).map((im, i) => (
                            <Photo key={im.id} src={im.url} alt={`${d.title} photo ${i + 1}`} tone={i}
                                className={cx(i === 0 ? 'col-span-2 aspect-video sf-md:col-span-1 sf-md:row-span-2 sf-md:aspect-auto' : 'aspect-square sf-md:aspect-auto', 'sf-md:h-full')} />
                        ))}
                    </div>
                    {imgs.length > 5 && (
                        <div className="mt-2 grid grid-cols-2 gap-2 sf-md:mt-3 sf-md:grid-cols-4 sf-md:gap-3">
                            {imgs.slice(5).map((im, i) => <Photo key={im.id} src={im.url} alt={`${d.title} photo ${i + 6}`} tone={i + 1} className="aspect-square" />)}
                        </div>
                    )}
                </section>
            );
        }
        case 'text': {
            const d = section.data;
            if (!d.title && !d.body) return null;
            return (
                <section className="pt-10 sf-md:pt-16">
                    <div className="grid items-center gap-4 rounded-sm border border-sf-line bg-white p-5 sf-md:grid-cols-[1fr_auto] sf-md:gap-6 sf-md:p-8">
                        <div>
                            {d.title && <h2 className="mb-2 text-balance text-xl font-semibold tracking-tight text-slate-900 sf-md:text-2xl">{d.title}</h2>}
                            <Prose text={d.body} />
                        </div>
                        {d.button?.label && <StoreBtn button={d.button} ctx={ctx} variant="secondary" size="lg" block className="sf-md:w-auto" />}
                    </div>
                </section>
            );
        }
        case 'contact': {
            const d = section.data;
            const address = businessAddress(b);
            const phone = b.phoneNumber;
            const wa = b.whatsappNumber || b.phoneNumber;
            if (!address && !phone && !wa && !d.hours) return null;
            const hours = d.hours.split('\n').map((l) => l.trim()).filter(Boolean).map((l) => {
                const k = l.indexOf(':');
                return k > 0 ? [l.slice(0, k).trim(), l.slice(k + 1).trim()] : [l, ''];
            });
            const waHref = whatsappUrl(wa, `Hi, I found your shop ${b.businessName || ''} online.`);
            return (
                <section className="pt-10 sf-md:pt-16">
                    <SectionHead title={d.title || 'Visit or contact us'} />
                    <div className="grid gap-3 sf-md:grid-cols-[1.2fr_1fr] sf-md:gap-6">
                        <div className="grid content-start gap-4 rounded-sm border border-sf-line bg-white p-4 shadow-sf-card sf-md:p-5">
                            {address && (
                                <div className="flex items-start gap-3">
                                    <MapPin className="mt-0.5 size-5 shrink-0 text-sf-primary" aria-hidden />
                                    <div className="text-sm">
                                        <b className="block font-semibold text-slate-900">{b.businessName}</b>
                                        <span className="text-slate-600">{address}</span>
                                        <div className="mt-1.5">
                                            <a href={`https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(`${b.businessName || ''} ${address}`)}`} target="_blank" rel="noopener noreferrer" className="font-medium text-sf-primary hover:underline">Open in Google Maps</a>
                                        </div>
                                    </div>
                                </div>
                            )}
                            {hours.length > 0 && (
                                <div className="flex items-start gap-3">
                                    <Clock className="mt-0.5 size-5 shrink-0 text-sf-primary" aria-hidden />
                                    <div className="flex-1 text-sm">
                                        <b className="block font-semibold text-slate-900">Opening hours</b>
                                        <dl className="mt-1.5 grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 text-[13px] text-slate-600">
                                            {hours.map(([day, time], i) => (
                                                <React.Fragment key={i}><dt className="font-medium text-slate-900">{day}</dt><dd className="tabular-nums">{time}</dd></React.Fragment>
                                            ))}
                                        </dl>
                                    </div>
                                </div>
                            )}
                        </div>
                        <div className="grid content-start gap-4 rounded-sm border border-sf-line bg-white p-4 shadow-sf-card sf-md:p-5">
                            {phone && <div className="flex items-start gap-3"><Phone className="mt-0.5 size-5 shrink-0 text-sf-primary" aria-hidden /><div className="text-sm"><b className="block font-semibold text-slate-900">Call</b><span className="select-all text-slate-600">{formatPhone(phone)}</span></div></div>}
                            {wa && <div className="flex items-start gap-3"><MessageCircle className="mt-0.5 size-5 shrink-0 text-sf-primary" aria-hidden /><div className="text-sm"><b className="block font-semibold text-slate-900">WhatsApp</b><span className="select-all text-slate-600">{formatPhone(wa)}</span></div></div>}
                            {b.email && <div className="flex items-start gap-3"><Mail className="mt-0.5 size-5 shrink-0 text-sf-primary" aria-hidden /><div className="text-sm"><b className="block font-semibold text-slate-900">Email</b><span className="select-all text-slate-600">{b.email}</span></div></div>}
                            <div className="mt-1 grid grid-cols-2 gap-2">
                                {waHref && (ctx.preview ? <span className={btnClass('whatsapp')}>WhatsApp</span> : <a href={waHref} target="_blank" rel="noopener noreferrer" className={btnClass('whatsapp')}><MessageCircle className="size-4" />WhatsApp</a>)}
                                {phone && (ctx.preview ? <span className={btnClass('secondary')}>Call shop</span> : <a href={`tel:${phone.replace(/\D/g, '')}`} className={btnClass('secondary')}><Phone className="size-4" />Call shop</a>)}
                            </div>
                        </div>
                    </div>
                </section>
            );
        }
    }
};

export const storeAddress = businessAddress;
