import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { ArrowUpRight, Check, Gift, Globe, LayoutDashboard, Mail, PanelsTopLeft, ShoppingBag, Snowflake, Terminal } from 'lucide-react'
import { WhatsAppIcon } from './WhatsAppIcon'
import { christmasOffer, contact, emailUrl, whatsappUrl } from './authorContact'
import './AuthorPage.css'

const services = [
  { icon: Globe, title: 'Páginas web', description: 'Sitios web rápidos y adaptables para presentar tu negocio en internet.' },
  { icon: PanelsTopLeft, title: 'Aplicaciones web', description: 'Administra información, procesos y actividades desde cualquier dispositivo.' },
  { icon: LayoutDashboard, title: 'Sistemas para negocios', description: 'Gestiona ventas, pedidos, clientes y gastos con herramientas hechas para tu negocio.' },
  { icon: ShoppingBag, title: 'Tiendas en línea', description: 'Presenta tus productos y recibe pedidos por internet.' },
]
const links = [['inicio', 'Inicio', 'home'], ['servicios', 'Servicios', 'apps'], ['sobre-mi', 'Sobre mí', 'person'], ['contacto', 'Contacto', 'mail']] as const

// Material Icons, Google, Apache 2.0 (github.com/google/material-design-icons).
const materialPaths = {
  home: 'M10 20v-6h4v6h5v-8h3L12 3 2 12h3v8z',
  apps: 'M4 8h4V4H4v4zm6 0h4V4h-4v4zm6-4v4h4V4h-4zM4 14h4v-4H4v4zm6 0h4v-4h-4v4zm6 0h4v-4h-4v4zM4 20h4v-4H4v4zm6 0h4v-4h-4v4zm6 0h4v-4h-4v4z',
  person: 'M12 12c2.21 0 4-1.79 4-4s-1.79-4-4-4-4 1.79-4 4 1.79 4 4 4zm0 2c-2.67 0-8 1.34-8 4v2h16v-2c0-2.66-5.33-4-8-4z',
  mail: 'M20 4H4c-1.1 0-1.99.9-1.99 2L2 18c0 1.1.9 2 2 2h16c1.1 0 2-.9 2-2V6c0-1.1-.9-2-2-2zm0 4-8 5-8-5V6l8 5 8-5v2z',
  place: 'M12 2C8.13 2 5 5.13 5 9c0 5.25 7 13 7 13s7-7.75 7-13c0-3.87-3.13-7-7-7zm0 9.5A2.5 2.5 0 1 1 12 6a2.5 2.5 0 0 1 0 5.5z',
}
function MaterialIcon({ name }: { name: keyof typeof materialPaths }) {
  return <svg width="20" height="20" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d={materialPaths[name]}/></svg>
}


function Brand() {
  return <a className="jair-brand" href="#inicio"><img className="jair-wordmark" src="/jair-logo.svg" alt="" width="44" height="44"/><div><strong>Jair Suárez</strong><small>Desarrollador web</small></div></a>
}

function ContactLinks() {
  return <div className="jair-contact-links">
    <a className="jair-action jair-primary" href={whatsappUrl}><WhatsAppIcon size={19} aria-hidden={true}/>Contáctame por WhatsApp<ArrowUpRight size={16} aria-hidden="true"/></a>
    <a className="jair-action jair-secondary" href={emailUrl}><Mail size={18} aria-hidden="true"/>Envíame un correo</a>
  </div>
}

function Location() {
  return <p className="jair-kicker jair-location"><span><MaterialIcon name="place"/></span>{contact.location}</p>
}

function Hero() {
  return <section className="jair-hero jair-wrap" id="inicio">
    <div className="jair-hero-copy jair-appear">
      <Location/>
      <h1>Desarrollo web y <span>soluciones digitales</span></h1>
      <p className="jair-intro">Convierto tus ideas en proyectos reales. Desarrollo páginas web, aplicaciones y sistemas para ayudarte a trabajar mejor.</p>
      <ul className="jair-indicators">
        {['Desarrollo profesional', 'Diseño adaptable', 'Soluciones personalizadas'].map(label => <li key={label}><Check size={15} aria-hidden="true"/>{label}</li>)}
      </ul>
      <ContactLinks/>
    </div>
    <figure className="jair-portrait jair-appear">
      <img src="/jair-suarez.jpg" width="1014" height="1280" alt="Jair Suárez" fetchPriority="high" decoding="async"/>
      <figcaption><Terminal size={19} aria-hidden="true"/>Desarrollador web y programador</figcaption>
    </figure>
  </section>
}

function Services() {
  return <section className="jair-wrap jair-section" id="servicios">
    <p className="jair-kicker">Servicios</p>
    <h2>¿Qué puedo hacer por tu negocio?</h2>
    <p className="jair-section-copy">Desarrollo soluciones digitales para facilitar tu trabajo y ayudarte a aprovechar la tecnología.</p>
    <div className="jair-services">
      {services.map(({ icon: Icon, title, description }) => <article className="jair-service" key={title} data-jair-reveal>
        <span><Icon size={24} aria-hidden="true"/></span><h3>{title}</h3><p>{description}</p>
      </article>)}
    </div>
  </section>
}

function About() {
  return <section className="jair-wrap jair-section jair-about" id="sobre-mi">
    <div data-jair-reveal>
      <p className="jair-kicker">Sobre mí</p>
      <h2>Un desarrollador que entiende tus necesidades</h2>
      <p>Soy Jair Suárez, desarrollador web y programador independiente en Buena Fe, Ecuador. Creo páginas web y aplicaciones para personas y negocios.</p>
      <p>Mi objetivo es convertir ideas y necesidades reales en herramientas digitales sencillas, funcionales y fáciles de utilizar.</p>
    </div>
    <div className="jair-code" data-jair-reveal aria-hidden="true">
      <div><Terminal size={18}/>jair.proyecto</div>
      <pre><code>{'const proyecto = {\n  idea: "Tu negocio",\n  objetivo: "Trabajar mejor",\n  solución: "A tu medida"\n};'}</code></pre>
    </div>
  </section>
}

const snowflakes = [5, 12, 21, 29, 39, 47, 54, 63, 72, 81, 89, 96]

function Snowfall() {
  return <div className="jair-snowfall" aria-hidden="true">
    {snowflakes.map((left, index) => <span key={left} style={{
      left: left + '%',
      animationDuration: (14 + (index % 5) * 2) + 's',
      animationDelay: -(index * 3 + 2) + 's',
    }}><Snowflake size={index % 3 === 0 ? 15 : 10}/></span>)}
  </div>
}

function ChristmasOffer() {
  return <section className="jair-wrap jair-section" aria-labelledby="jair-christmas-title">
    <div className="jair-christmas" data-jair-reveal>
      <div className="jair-christmas-copy">
        <p className="jair-kicker"><Gift size={19} aria-hidden="true"/>Promoción navideña</p>
        <h2 id="jair-christmas-title">Recibe una oferta navideña</h2>
        <p>Compárteme este cupón por WhatsApp y te enviaré una oferta para tu proyecto web.</p>
      </div>
      <details className="jair-coupon">
        <summary className="jair-action jair-primary"><Gift size={18} aria-hidden="true"/>Ver mi cupón</summary>
        <div className="jair-coupon-value">
          <code>{christmasOffer.code}</code>
          <a className="jair-action jair-secondary" href={christmasOffer.url}><WhatsAppIcon size={18} aria-hidden={true}/>Enviar cupón a Jair</a>
        </div>
      </details>
    </div>
  </section>
}

function Contact() {
  return <section className="jair-wrap jair-section" id="contacto">
    <div className="jair-contact" data-jair-reveal>
      <Location/>
      <h2>Hablemos de tu proyecto</h2>
      <p>¿Tienes una idea o necesitas una solución digital para tu negocio? Hablemos y encontremos la mejor manera de hacerla realidad.</p>
      <ContactLinks/>
    </div>
  </section>
}

export function AuthorPage() {
  const [current, setCurrent] = useState<string>('inicio')
  const site = useRef<HTMLDivElement>(null)
  const header = useRef<HTMLElement>(null)
  useLayoutEffect(() => {
    if (!header.current || !site.current) return
    const bar = header.current
    const page = site.current
    const size = () => page.style.setProperty('--jair-header-height', bar.offsetHeight + 'px')
    size()
    const observer = new ResizeObserver(size)
    observer.observe(bar)
    return () => observer.disconnect()
  }, [])

  useEffect(() => {
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return
    const observer = new IntersectionObserver(entries => {
      for (const entry of entries) {
        if (!entry.isIntersecting) continue
        entry.target.classList.add('jair-appear')
        observer.unobserve(entry.target)
      }
    }, { threshold: 0.14 })
    site.current?.querySelectorAll('[data-jair-reveal]').forEach(section => observer.observe(section))
    return () => observer.disconnect()
  }, [])
  useEffect(() => {
    const sections = [...(site.current?.querySelectorAll('main > section[id]') ?? [])]
    const observer = new IntersectionObserver(entries => {
      for (const entry of entries) {
        if (entry.isIntersecting) setCurrent(entry.target.id)
      }
    }, { rootMargin: '-' + Math.round(innerHeight * .28) + 'px 0px -' + Math.round(innerHeight * .55) + 'px 0px' })
    sections.forEach(section => observer.observe(section))
    return () => observer.disconnect()
  }, [])

  useEffect(() => {
    document.title = 'Jair Suárez | Desarrollador web en Buena Fe, Ecuador'
    const description = document.querySelector<HTMLMetaElement>('meta[name="description"]') ?? document.createElement('meta')
    description.name = 'description'
    description.content = 'Jair Suárez. Desarrollo de páginas web, aplicaciones, tiendas en línea y sistemas para negocios en Buena Fe, Ecuador.'
    if (!description.isConnected) document.head.append(description)
  }, [])
  return <div className="jair-site" ref={site}>
    <Snowfall/>
    <header className="jair-header" ref={header}><div className="jair-wrap">
      <Brand/>
      <nav aria-label="Navegación principal">{links.map(([id, label, icon]) => <a key={id} href={'#' + id} aria-current={current === id ? 'location' : undefined} onClick={() => setCurrent(id)}><MaterialIcon name={icon}/><span>{label}</span></a>)}</nav>
    </div></header>
    <main><Hero/><Services/><About/><ChristmasOffer/><Contact/></main>
    <footer className="jair-footer">
      <div className="jair-wrap jair-footer-main">
        <div className="jair-footer-identity"><Brand/><Location/></div>
        <nav aria-label="Enlaces del pie de página">{links.map(([id, label, icon]) => <a key={id} href={'#' + id}><MaterialIcon name={icon}/>{label}</a>)}</nav>
        <div className="jair-footer-contact">
          <a href={whatsappUrl}><WhatsAppIcon aria-hidden={true}/>WhatsApp</a>
          <a href={emailUrl}><MaterialIcon name="mail"/>Correo</a>
        </div>
      </div>
      <div className="jair-wrap jair-footer-bottom"><p>Tu idea, mi código.</p><a href="#inicio">Volver arriba ↑</a></div>
    </footer>
  </div>
}
