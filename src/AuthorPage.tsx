import { useEffect, useLayoutEffect, useRef } from 'react'
import { ArrowUpRight, Check, CodeXml, Globe, LayoutDashboard, Mail, MapPin, PanelsTopLeft, ShoppingBag, Terminal } from 'lucide-react'
import { WhatsAppIcon } from './WhatsAppIcon'
import { contact, emailUrl, whatsappUrl } from './authorContact'
import './AuthorPage.css'

const services = [
  { icon: Globe, title: 'Páginas web', description: 'Sitios web rápidos y adaptables para presentar tu negocio en internet.' },
  { icon: PanelsTopLeft, title: 'Aplicaciones web', description: 'Administra información, procesos y actividades desde cualquier dispositivo.' },
  { icon: LayoutDashboard, title: 'Sistemas para negocios', description: 'Gestiona ventas, pedidos, clientes y gastos con herramientas hechas para tu negocio.' },
  { icon: ShoppingBag, title: 'Tiendas en línea', description: 'Presenta tus productos y recibe pedidos por internet.' },
]
const links = [['inicio', 'Inicio', Globe], ['servicios', 'Servicios', LayoutDashboard], ['sobre-mi', 'Sobre mí', CodeXml], ['contacto', 'Contacto', Mail]] as const

function Brand() {
  return <a className="jair-brand" href="#inicio"><span><CodeXml size={23} aria-hidden="true"/></span><div><strong>Jair Suárez</strong><small>Desarrollador web</small></div></a>
}

function ContactLinks() {
  return <div className="jair-contact-links">
    <a className="jair-action jair-primary" href={whatsappUrl}><WhatsAppIcon size={19} aria-hidden={true}/>Contáctame por WhatsApp<ArrowUpRight size={16} aria-hidden="true"/></a>
    <a className="jair-action jair-secondary" href={emailUrl}><Mail size={18} aria-hidden="true"/>Envíame un correo</a>
  </div>
}

function Location() {
  return <p className="jair-kicker jair-location"><span><MapPin size={18} aria-hidden="true"/></span>{contact.location}</p>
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
  return <section className="jair-wrap jair-section" id="servicios" data-jair-reveal>
    <p className="jair-kicker">Servicios</p>
    <h2>¿Qué puedo hacer por tu negocio?</h2>
    <p className="jair-section-copy">Desarrollo soluciones digitales para facilitar tu trabajo y ayudarte a aprovechar la tecnología.</p>
    <div className="jair-services">
      {services.map(({ icon: Icon, title, description }) => <article className="jair-service" key={title}>
        <span><Icon size={24} aria-hidden="true"/></span><h3>{title}</h3><p>{description}</p>
      </article>)}
    </div>
  </section>
}

function About() {
  return <section className="jair-wrap jair-section jair-about" id="sobre-mi" data-jair-reveal>
    <div>
      <p className="jair-kicker">Sobre mí</p>
      <h2>Un desarrollador que entiende tus necesidades</h2>
      <p>Soy Jair Suárez, desarrollador web y programador independiente en Buena Fe, Ecuador. Creo páginas web y aplicaciones para personas y negocios.</p>
      <p>Mi objetivo es convertir ideas y necesidades reales en herramientas digitales sencillas, funcionales y fáciles de utilizar.</p>
    </div>
    <div className="jair-code" aria-hidden="true">
      <div><Terminal size={18}/>jair.proyecto</div>
      <pre><code>{'const proyecto = {\n  idea: "Tu negocio",\n  objetivo: "Trabajar mejor",\n  solución: "A tu medida"\n};'}</code></pre>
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
    document.title = 'Jair Suárez | Desarrollador web en Buena Fe, Ecuador'
    const description = document.querySelector<HTMLMetaElement>('meta[name="description"]') ?? document.createElement('meta')
    description.name = 'description'
    description.content = 'Jair Suárez. Desarrollo de páginas web, aplicaciones, tiendas en línea y sistemas para negocios en Buena Fe, Ecuador.'
    if (!description.isConnected) document.head.append(description)
  }, [])
  return <div className="jair-site" ref={site}>
    <header className="jair-header" ref={header}><div className="jair-wrap">
      <Brand/>
      <nav aria-label="Navegación principal">{links.map(([id, label, Icon]) => <a key={id} href={'#' + id}><Icon size={16} aria-hidden="true"/>{label}</a>)}</nav>
    </div></header>
    <main><Hero/><Services/><About/><Contact/></main>
    <footer className="jair-footer"><div className="jair-wrap">
      <Brand/>
      <p>Buena Fe, Ecuador · Tu idea, mi código.</p>
      <div><a href={whatsappUrl}>WhatsApp</a><a href={emailUrl}>Correo</a></div>
    </div></footer>
  </div>
}
