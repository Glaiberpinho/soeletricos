import { useEffect, useMemo, useState, useRef } from 'react'
import {
  Search, CarFront, Plus, LogOut, ChevronLeft, ChevronRight,
  X, Mail, Upload, Zap, MapPin, Trash2, ArrowLeft, Pencil, ImagePlus
} from 'lucide-react'
import { auth, db, firebaseReady } from './firebase'
import { signInAnonymously, onAuthStateChanged, createUserWithEmailAndPassword, signInWithEmailAndPassword, signOut, sendPasswordResetEmail, sendEmailVerification, updatePassword, reauthenticateWithCredential, EmailAuthProvider } from 'firebase/auth'
import { addDoc, collection, getDoc, getDocs, query, orderBy, serverTimestamp, deleteDoc, doc, setDoc, updateDoc, where, limit, startAfter, getCountFromServer, documentId, runTransaction, Timestamp } from 'firebase/firestore'

// Mensagens amigáveis na interface; os detalhes técnicos permanecem no console.
function friendlyError(error, fallback = 'Não foi possível concluir a operação. Tente novamente.') {
  const code = String(error?.code || '')
  if (code === 'permission-denied' || code.endsWith('/permission-denied'))
    return 'Sua conta não tem autorização para realizar esta operação. Confira seu acesso e tente novamente.'
  if (code === 'unavailable' || code.endsWith('/unavailable') || code === 'auth/network-request-failed')
    return 'Não foi possível conectar ao serviço. Verifique sua internet e tente novamente.'
  if (code === 'auth/too-many-requests' || code === 'resource-exhausted')
    return 'Muitas tentativas em pouco tempo. Aguarde um pouco e tente novamente.'
  if (code === 'auth/requires-recent-login')
    return 'Por segurança, saia da conta, entre novamente e repita a operação.'
  if (code === 'auth/weak-password')
    return 'Escolha uma senha mais forte, com pelo menos 6 caracteres.'
  if (code === 'auth/invalid-email')
    return 'Informe um endereço de e-mail válido.'
  if (code === 'auth/email-already-in-use')
    return 'Este e-mail já está cadastrado. Faça login.'
  // Erros de validação criados pelo próprio site já são textos seguros em português.
  const message = String(error?.message || '')
  if (!code && /^(Confirme seu e-mail|As fotos ultrapassaram|A foto |Não foi possível ler |O arquivo |Seu navegador não conseguiu|Entre com e-mail e senha)/.test(message))
    return message
  return fallback
}

const PAGE_SIZE = 18
const FIRST_ROW_SIZE = 3
const HOME_VIEW = JSON.stringify(['', '', 1])
const HOME_PREVIEW_KEY = 'soeletricos-home-preview-v1'
const BANNER_PREVIEW_KEY = 'soeletricos-banner-preview-v1'
const STARTUP_CACHE_MS = 60 * 1000
const MAX_BANNER_WAIT_MS = 2500
const NO_CAMPAIGNS = []

function readStartupPreview(key) {
  try {
    const cached = JSON.parse(sessionStorage.getItem(key))
    if (cached?.expiresAt > Date.now() && Array.isArray(cached.items)) return cached.items
  } catch {}
  return []
}

function saveStartupPreview(key, items) {
  try {
    sessionStorage.setItem(key, JSON.stringify({ items, expiresAt: Date.now() + STARTUP_CACHE_MS }))
  } catch {}
}

// Uma prioridade aleatória por anúncio, mantida enquanto a página estiver aberta.
function orderHomeListings(listings, randomRanks) {
  for (const listing of listings) {
    if (!randomRanks.has(listing.id)) {
      randomRanks.set(listing.id, Math.random())
    }
  }
  return [...listings].sort((a, b) => randomRanks.get(a.id) - randomRanks.get(b.id))
}

function saveHomePreview(listings) {
  saveStartupPreview(HOME_PREVIEW_KEY, listings.slice(0, FIRST_ROW_SIZE).map(item => ({
    id: item.id, title: item.title, price: item.price, city: item.city, state: item.state,
    vehicleType: item.vehicleType, manufactureYear: item.manufactureYear, modelYear: item.modelYear,
    photoUrls: item.photoUrls?.slice(0, 1), previewOnly: true
  })))
}

function saveBannerPreview(campaigns) {
  saveStartupPreview(BANNER_PREVIEW_KEY, campaigns.filter(c => c.active === true).map(c => ({
    id: c.id, name: c.name, position: c.position, city: c.city, state: c.state, active: true,
    imageUrl: c.imageUrl, mobileImageUrl: c.mobileImageUrl, destinationUrl: c.destinationUrl,
    startDate: c.startDate, endDate: c.endDate
  })))
}

function invalidateStartupPreview(key) {
  try { sessionStorage.removeItem(key) } catch {}
}
const VISITOR_CITY_KEY = 'soeletricos-visitor-city-v1'
const VISITOR_CITY_DISMISSED_KEY = 'soeletricos-city-dismissed-v1'
const IP_CITY_CACHE_KEY = 'soeletricos-ip-city-v1'
const IP_CITY_CACHE_MS = 30 * 60 * 1000

function isVisitorPlace(value) {
  return Boolean(typeof value?.city === 'string' && value.city.trim() && /^[A-Z]{2}$/.test(value.state || ''))
}

function initialVisitorPlace() {
  try {
    const manualPlace = JSON.parse(localStorage.getItem(VISITOR_CITY_KEY))
    if (isVisitorPlace(manualPlace)) return manualPlace
  } catch {}
  try {
    const cached = JSON.parse(sessionStorage.getItem(IP_CITY_CACHE_KEY))
    if (cached?.expiresAt > Date.now() && isVisitorPlace(cached.place)) return cached.place
  } catch {}
  return null
}
const CURRENT_YEAR = new Date().getFullYear()
const YEAR_OPTIONS = Array.from({ length: CURRENT_YEAR - 1900 + 3 }, (_, i) => CURRENT_YEAR + 2 - i)
function listingYears(item) {
  const manufacture = Number.isInteger(item.manufactureYear) ? item.manufactureYear : null
  const model = Number.isInteger(item.modelYear) ? item.modelYear : null
  if (manufacture && model) return `${manufacture}/${model}`
  if (manufacture) return `Fabricação ${manufacture}`
  if (model) return `Modelo ${model}`
  return ''
}
function YearFields({ manufactureYear, setManufactureYear, modelYear, setModelYear }) {
  return <div className="two-fields listing-years">
    <div><label htmlFor="manufacture-year">Ano de fabricação</label><select id="manufacture-year" value={manufactureYear} onChange={e => setManufactureYear(e.target.value)}><option value="">Selecione o ano</option>{YEAR_OPTIONS.map(year => <option key={year} value={year}>{year}</option>)}</select></div>
    <div><label htmlFor="model-year">Ano do modelo</label><select id="model-year" value={modelYear} onChange={e => setModelYear(e.target.value)}><option value="">Selecione o ano</option>{YEAR_OPTIONS.map(year => <option key={year} value={year}>{year}</option>)}</select></div>
  </div>
}
const ADMIN_UID = 'y97qT8VFbbRcf2UFXy69tj8hSnH2'
// Data de transição: anúncios antigos não são apagados, apenas ocultados da vitrine.
const NEW_LISTINGS_FROM = new Date('2026-11-14T00:00:00-03:00').getTime()

function readFilePreview(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onerror = reject
    reader.onload = () => resolve(reader.result)
    reader.readAsDataURL(file)
  })
}

const MAX_LISTING_PHOTOS = 6
const MAX_LISTING_PHOTO_BYTES = 700 * 1024
const PHOTO_SLOTS = Array.from({ length: MAX_LISTING_PHOTOS }, (_, index) => index)

// Os limites se aplicam ao tamanho da imagem codificada em Base64.
function compressImage(file, targetBytes = 140 * 1024, maxBytes = 170 * 1024) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onerror = () => reject(new Error(`Não foi possível ler ${file.name}.`))
    reader.onload = () => {
      const img = new Image()
      img.onerror = () => reject(new Error(`O arquivo ${file.name} não é uma imagem válida.`))
      img.onload = async () => {
        const canvas = document.createElement('canvas')
        const context = canvas.getContext('2d')
        if (!context) return reject(new Error('Seu navegador não conseguiu processar a imagem.'))
        let maxDimension = 960
        let quality = 0.72
        let dataUrl = ''
        for (let attempt = 0; attempt < 12; attempt++) {
          const scale = Math.min(1, maxDimension / Math.max(img.width, img.height))
          canvas.width = Math.max(1, Math.round(img.width * scale))
          canvas.height = Math.max(1, Math.round(img.height * scale))
          context.clearRect(0, 0, canvas.width, canvas.height)
          context.drawImage(img, 0, 0, canvas.width, canvas.height)
          dataUrl = canvas.toDataURL('image/jpeg', quality)
          if (dataUrl.length <= targetBytes) return resolve(dataUrl)
          if (quality > 0.42) quality -= 0.08
          else { maxDimension = Math.round(maxDimension * 0.82); quality = 0.62 }
        }
        if (dataUrl && dataUrl.length <= maxBytes) resolve(dataUrl)
        else reject(new Error(`A foto ${file.name} ficou muito grande mesmo após a compressão. Escolha outra imagem ou reduza sua resolução.`))
      }
      img.src = reader.result
    }
    reader.readAsDataURL(file)
  })
}

async function prepareListingPhotos(photos) {
  const selectedPhotos = photos.filter(Boolean)
  if (selectedPhotos.length > MAX_LISTING_PHOTOS) {
    throw new Error(`Você pode enviar no máximo ${MAX_LISTING_PHOTOS} fotos.`)
  }

  const photoUrls = []
  for (const photo of selectedPhotos) {
    photoUrls.push(typeof photo === 'string' ? photo : await compressImage(photo))
  }
  const photoBytes = photoUrls.reduce((total, photo) => total + photo.length, 0)
  if (photoBytes <= MAX_LISTING_PHOTO_BYTES) return photoUrls
  if (selectedPhotos.length <= 4) {
    throw new Error('As fotos ultrapassaram o limite seguro de 700 KB. Remova uma foto ou escolha imagens menores.')
  }

  // Só recomprime quando o conjunto excede o limite e dá mais espaço à capa.
  const coverBytes = 140 * 1024
  const detailBytes = Math.floor((MAX_LISTING_PHOTO_BYTES - coverBytes) / (selectedPhotos.length - 1))
  for (const [index, photo] of selectedPhotos.entries()) {
    const limit = index === 0 ? coverBytes : detailBytes
    if (photoUrls[index].length <= limit) continue

    const file = typeof photo === 'string'
      ? new File([await (await fetch(photo)).blob()], `foto ${index + 1}`)
      : photo
    photoUrls[index] = await compressImage(file, limit, limit)
  }
  return photoUrls
}

// Máscara somente de reais inteiros: "129000" vira "129.000".
// Sem centavos automáticos, para que digitar e apagar (Backspace) funcionem naturalmente.
function formatPriceEditing(value) {
  const digits = String(value ?? '').replace(/\D/g, '').slice(0, 12)
  const normalized = digits.replace(/^0+(?=\d)/, '')
  return normalized ? normalized.replace(/\B(?=(\d{3})+(?!\d))/g, '.') : ''
}

function formatStoredPrice(value) {
  const amount = Number(value)
  if (!Number.isFinite(amount) || amount <= 0) return ''
  return formatPriceEditing(String(Math.round(amount)))
}

function formatCurrency(value) {
  const amount = Number(value)
  return Number.isFinite(amount) && amount > 0
    ? amount.toLocaleString('pt-BR', { style: 'currency', currency: 'BRL', minimumFractionDigits: Number.isInteger(amount) ? 0 : 2, maximumFractionDigits: 2 })
    : 'Consulte o valor'
}

// Localização aproximada por IP: não solicita GPS ou permissão do navegador.
// Se o provedor falhar ou retornar uma cidade incerta, mantém os espaços vazios.
function normalizePlace(value) {
  return String(value || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '')
    .toLowerCase().replace(/\s+/g, ' ').trim()
}

// Prefixos de 2 a 6 caracteres, mais a palavra inteira.
// Limitamos a 8 palavras distintas para manter menos de 1200 entradas por anuncio.
const SEARCH_MAX_WORDS = 8
function titleTokens(value) {
  return [...new Set(normalizePlace(value).match(/[a-z0-9]+/g) || [])]
}
function wordPrefixes(word) {
  const prefixes = []
  for (let size = 2; size <= Math.min(6, word.length); size++) prefixes.push(word.slice(0, size))
  prefixes.push(word)
  return [...new Set(prefixes)]
}
function titleSearchIndex(value) {
  const words = titleTokens(value).slice(0, SEARCH_MAX_WORDS)
  const variants = words.map(wordPrefixes)
  const keys = new Set()
  for (const options of variants) for (const prefix of options) keys.add(`word:${prefix}`)
  for (let i = 0; i < variants.length; i++) {
    for (let j = i + 1; j < variants.length; j++) {
      for (const first of variants[i]) {
        for (const second of variants[j]) keys.add(`pair:${[first, second].sort().join('|')}`)
      }
    }
  }
  return [...keys]
}
function titleSearchKey(tokens) {
  if (tokens.length === 1) return `word:${tokens[0]}`
  return `pair:${tokens.slice(0, 2).sort().join('|')}`
}
function matchesTitle(item, tokens) {
  const words = titleTokens(item.title)
  return tokens.every(token => words.some(word => word.startsWith(token)))
}

function horizontalBannerKey(campaign) {
  return JSON.stringify([campaign.imageUrl, campaign.mobileImageUrl || ''])
}

function CampaignSlot({ campaigns, position, onHorizontalSettled }) {
  const options = campaigns.filter(c => c.position === position)
  const [index, setIndex] = useState(0)
  useEffect(() => { setIndex(0) }, [campaigns, position])
  useEffect(() => {
    if (options.length < 2) return
    const timer = setInterval(() => setIndex(i => (i + 1) % options.length), 8000)
    return () => clearInterval(timer)
  }, [options.length, position])
  const campaign = options[index % Math.max(1, options.length)]
  const horizontal = position === 'horizontal'
  const horizontalImage = useRef(null)
  const bannerKey = horizontal && campaign ? horizontalBannerKey(campaign) : null

  function finishHorizontalImage(event) {
    if (!onHorizontalSettled) return
    const image = event.currentTarget
    const source = image.currentSrc
    const notify = () => {
      if (horizontalImage.current === image && image.currentSrc === source) onHorizontalSettled(bannerKey)
    }
    if (event.type === 'load' && typeof image.decode === 'function') {
      image.decode().then(notify, notify)
    } else {
      notify()
    }
  }

  if (!campaign) return horizontal
    ? <section className="top-ad" aria-label="Espaço publicitário superior"><span className="ad-label">PUBLICIDADE</span><div><strong>SEU ANÚNCIO AQUI</strong><small>Espaço para banner publicitário horizontal</small></div></section>
    : <aside className="side-ad"><span>PUBLICIDADE</span><strong>SEU<br/>ANÚNCIO<br/>AQUI</strong><small>Banner vertical</small></aside>
  return horizontal
    ? <section className="top-ad campaign-ad" aria-label="Publicidade local"><span className="ad-label">PUBLICIDADE</span><a href={campaign.destinationUrl} target="_blank" rel="noopener noreferrer sponsored" aria-label={`Abrir publicidade de ${campaign.name}`}><picture key={bannerKey} style={{ display: 'block', width: '100%', height: '100%' }}>{campaign.mobileImageUrl && <source media="(max-width: 760px) and (orientation: portrait)" srcSet={campaign.mobileImageUrl} />}<img ref={horizontalImage} src={campaign.imageUrl} alt={campaign.name} loading="eager" fetchPriority="high" decoding="async" onLoad={finishHorizontalImage} onError={finishHorizontalImage} style={{ display: 'block', width: '100%', height: '100%', objectFit: 'contain' }} /></picture></a></section>
    : <aside className="side-ad campaign-ad" aria-label="Publicidade local"><span className="ad-label">PUBLICIDADE</span><a href={campaign.destinationUrl} target="_blank" rel="noopener noreferrer sponsored" aria-label={`Abrir publicidade de ${campaign.name}`}><img src={campaign.imageUrl} alt={campaign.name} loading="lazy" decoding="async"/></a></aside>
}

function AdCard({ item, eager, onOpen }) {
  return <button className="ad-card" onClick={() => onOpen(item)}>
    <div className="ad-photo">
      <img src={item.photoUrls?.[0] || 'https://placehold.co/600x400/eaf1ed/426354?text=Foto+do+veiculo'} alt={item.title} loading={eager ? 'eager' : 'lazy'} decoding="async" />
      <span className="electric-tag"><Zap size={12}/> {item.vehicleType === 'hybrid' ? 'Híbrido' : 'Elétrico'}</span>
    </div>
    <div className="ad-info">
      <div className="ad-title-row">
        <h3 title={item.title}>{item.title}</h3>
        {listingYears(item) && <span className="listing-year-info">{listingYears(item)}</span>}
      </div>
      <div className="ad-price-row">
        <strong>{item.price ? formatCurrency(item.price) : 'Consulte o valor'}</strong>
        <small className="ad-city" title={item.city ? `${item.city}${item.state ? ` - ${item.state}` : ''}` : ''}><MapPin size={13}/> {item.city ? `${item.city}${item.state ? ` - ${item.state}` : ''}` : 'Local não informado'}</small>
      </div>
    </div>
  </button>
}

// Desktop: mantém os campos com datalist que já funcionavam.
function DesktopListingLocationFields({ uf, setUf, city, setCity, statesList, citiesList, citiesLoading }) {
  return (
    <div className="two-fields"><div><label htmlFor="listing-state">Estado (UF)</label><input id="listing-state" list="listing-states" value={uf} maxLength={2} autoComplete="off" placeholder="Digite a UF (ex.: MG)" onChange={e => setUf(e.target.value.toUpperCase().replace(/[^A-Z]/g, '').slice(0, 2))}/><datalist id="listing-states">{statesList.map(item => <option key={item.id} value={item.sigla} label={item.nome}/>)}</datalist></div><div><label htmlFor="listing-city">Cidade</label><input id="listing-city" list="listing-cities" value={city} autoComplete="off" placeholder={citiesLoading ? 'Carregando cidades...' : !uf ? 'Informe a UF primeiro' : 'Digite para pesquisar'} disabled={!uf || citiesLoading} onChange={e => setCity(e.target.value)}/><datalist id="listing-cities">{citiesList.map(item => <option key={item.id} value={item.nome}/>)}</datalist></div></div>
  )
}

// Sugestões próprias em vez de <datalist>, que não é consistente em navegadores móveis.
function MobileListingLocationFields({ uf, setUf, city, setCity, statesList, citiesList, citiesLoading }) {
  const [openField, setOpenField] = useState('')
  const closeTimer = useRef(null)
  useEffect(() => () => clearTimeout(closeTimer.current), [])
  const stateOptions = statesList.filter(item => {
    const term = normalizePlace(uf)
    return !term || normalizePlace(item.sigla).startsWith(term) || normalizePlace(item.nome).startsWith(term)
  }).slice(0, 27)
  const cityOptions = citiesList.filter(item => normalizePlace(item.nome).includes(normalizePlace(city))).slice(0, 35)
  const show = field => { clearTimeout(closeTimer.current); setOpenField(field) }
  const blur = () => { closeTimer.current = setTimeout(() => setOpenField(''), 220) }
  function chooseState(value) {
    setUf(value)
    setCity('')
    setOpenField('')
  }
  function chooseCity(value) { setCity(value); setOpenField('') }
  return <div className="two-fields listing-location-fields">
    <div className="location-suggest-field">
      <label htmlFor="listing-state">Estado (UF)</label>
      <input id="listing-state" value={uf} maxLength={2} autoComplete="off" placeholder="Digite a UF (ex.: MG)"
        onFocus={() => show('state')} onBlur={blur}
        onChange={e => { setUf(e.target.value.toUpperCase().replace(/[^A-Z]/g, '').slice(0, 2)); setOpenField('state') }}
        aria-expanded={openField === 'state'} aria-controls="state-suggestions" aria-autocomplete="list" role="combobox" />
      {openField === 'state' && stateOptions.length > 0 && <div className="location-suggestions" id="state-suggestions" role="listbox">
        {stateOptions.map(item => <button type="button" role="option" aria-selected={uf === item.sigla} key={item.id}
          onMouseDown={e => e.preventDefault()} onClick={() => chooseState(item.sigla)}>{item.sigla} — {item.nome}</button>)}
      </div>}
    </div>
    <div className="location-suggest-field">
      <label htmlFor="listing-city">Cidade</label>
      <input id="listing-city" value={city} autoComplete="off" placeholder={citiesLoading ? 'Carregando cidades...' : !uf ? 'Informe a UF primeiro' : 'Digite para pesquisar'}
        disabled={!/^[A-Z]{2}$/.test(uf) || citiesLoading} onFocus={() => show('city')} onBlur={blur}
        onChange={e => { setCity(e.target.value); setOpenField('city') }}
        aria-expanded={openField === 'city'} aria-controls="city-suggestions" aria-autocomplete="list" role="combobox" />
      {openField === 'city' && cityOptions.length > 0 && <div className="location-suggestions" id="city-suggestions" role="listbox">
        {cityOptions.map(item => <button type="button" role="option" aria-selected={city === item.nome} key={item.id}
          onMouseDown={e => e.preventDefault()} onClick={() => chooseCity(item.nome)}>{item.nome}</button>)}
      </div>}
    </div>
  </div>
}

// Um celular continua usando o mesmo campo ao girar entre vertical e horizontal.
// Em computadores, preserva o datalist original.
function ListingLocationFields(props) {
  const [touchDevice, setTouchDevice] = useState(() =>
    typeof window !== 'undefined' && window.matchMedia('(hover: none) and (pointer: coarse)').matches
  )
  useEffect(() => {
    const query = window.matchMedia('(hover: none) and (pointer: coarse)')
    const refresh = () => setTouchDevice(query.matches)
    refresh()
    query.addEventListener?.('change', refresh)
    return () => query.removeEventListener?.('change', refresh)
  }, [])
  return touchDevice ? <MobileListingLocationFields {...props} /> : <DesktopListingLocationFields {...props} />
}


// Exclusivo da administração de publicidades: UF primeiro e cidade pesquisável.
// Campos em branco significam campanha nacional; o salvamento converte para
// BR / Todas, formato já aceito pelas regras atuais do Firestore.
function CampaignLocationFields({ state, setState, city, setCity }) {
  const [cities, setCities] = useState([])
  const [loading, setLoading] = useState(false)
  const [open, setOpen] = useState(false)
  const [error, setError] = useState(false)
  const timer = useRef(null)
  useEffect(() => () => clearTimeout(timer.current), [])
  useEffect(() => {
    if (!state) { setCities([]); setLoading(false); setError(false); return }
    const controller = new AbortController()
    setCities([])
    setLoading(true)
    setError(false)
    fetch(`https://servicodados.ibge.gov.br/api/v1/localidades/estados/${state}/municipios?orderBy=nome`, { signal: controller.signal })
      .then(r => { if (!r.ok) throw new Error('IBGE indisponível'); return r.json() })
      .then(data => { if (!controller.signal.aborted) setCities(data) })
      .catch(e => { if (e.name !== 'AbortError' && !controller.signal.aborted) setError(true) })
      .finally(() => { if (!controller.signal.aborted) setLoading(false) })
    return () => controller.abort()
  }, [state])
  const matches = cities.filter(item => normalizePlace(item.nome).includes(normalizePlace(city))).slice(0, 35)
  return <>
    <div className="two-fields">
      <div>
        <label htmlFor="campaign-state">Estado (UF)</label>
        <select id="campaign-state" value={state} onChange={e => { setState(e.target.value); setCity(''); setOpen(false) }}>
          <option value="">Selecione o estado (opcional)</option>
          {['AC','AL','AP','AM','BA','CE','DF','ES','GO','MA','MT','MS','MG','PA','PB','PR','PE','PI','RJ','RN','RS','RO','RR','SC','SP','SE','TO'].map(uf => <option key={uf} value={uf}>{uf}</option>)}
        </select>
      </div>
      <div className="location-suggest-field">
        <label htmlFor="campaign-city">Cidade</label>
        <input id="campaign-city" type="text" autoComplete="off" value={city} disabled={!state || loading}
          placeholder={!state ? 'Selecione a UF ou deixe vazio' : loading ? 'Carregando cidades...' : 'Digite para escolher a cidade'}
          onFocus={() => { clearTimeout(timer.current); setOpen(true) }}
          onBlur={() => { timer.current = setTimeout(() => setOpen(false), 200) }}
          onChange={e => { setCity(e.target.value); setOpen(true) }}
          role="combobox" aria-autocomplete="list" aria-expanded={open && matches.length > 0}
          aria-controls="campaign-city-suggestions" />
        {open && !loading && matches.length > 0 && <div id="campaign-city-suggestions" className="location-suggestions" role="listbox">
          {matches.map(item => <button key={item.id} type="button" role="option" aria-selected={normalizePlace(city) === normalizePlace(item.nome)}
            onMouseDown={e => e.preventDefault()} onClick={() => { setCity(item.nome); setOpen(false) }}>{item.nome}</button>)}
        </div>}
      </div>
    </div>
    <p className="form-help">Para exibir em todo o Brasil onde não houver publicidade local, deixe <strong>Estado e Cidade vazios</strong>.</p>
    {error && <p className="form-help">Não foi possível carregar as cidades. Selecione novamente o estado ou tente mais tarde.</p>}
  </>
}

// Vídeo promocional independente dos banners já existentes.
function PromotionalVideo({ campaign, onClose }) {
  const videoRef = useRef(null)
  const [muted, setMuted] = useState(false)
  const [playing, setPlaying] = useState(false)
  const [blocked, setBlocked] = useState(false)
  const [ended, setEnded] = useState(false)
  useEffect(() => {
    const video = videoRef.current
    if (!video) return
    let valid = true
    video.muted = false
    const tryPlay = async () => {
      try {
        await video.play()
        if (valid) { setMuted(false); setPlaying(true); setBlocked(false) }
      } catch {
        if (!valid) return
        video.muted = true
        setMuted(true)
        try {
          await video.play()
          if (valid) { setPlaying(true); setBlocked(false) }
        } catch { if (valid) { setPlaying(false); setBlocked(true) } }
      }
    }
    tryPlay()
    return () => { valid = false; video.pause() }
  }, [campaign.id])
  async function enableAudio() {
    const video = videoRef.current
    if (!video) return
    video.muted = false
    try {
      await video.play()
      setMuted(false); setPlaying(true); setBlocked(false)
    } catch {
      video.muted = true
      setMuted(true)
      setBlocked(true)
    }
  }
  async function replay() {
    const video = videoRef.current
    if (!video) return
    video.currentTime = 0
    setEnded(false)
    try {
      await video.play()
      setPlaying(true); setBlocked(false)
    } catch {
      video.muted = true
      setMuted(true)
      try { await video.play(); setPlaying(true); setBlocked(false) }
      catch { setPlaying(false); setBlocked(true) }
    }
  }
  return <aside className="promo-video-float" aria-label="Vídeo promocional do Só Elétricos">
    <button type="button" className="promo-video-close" aria-label="Fechar vídeo promocional" onClick={onClose}><X size={19}/></button>
    <div className="promo-video-phone">
      <video ref={videoRef} src={campaign.videoUrl} playsInline preload="metadata" controls controlsList="nodownload"
        onPlay={() => { setPlaying(true); setEnded(false) }} onPause={() => setPlaying(false)}
        onError={() => setBlocked(true)} onEnded={() => { setEnded(true); setPlaying(false) }} />
    </div>
    {ended ? <button type="button" className="promo-video-sound" onClick={replay}>↻ Assistir novamente</button> :
      (muted || blocked) && <button type="button" className="promo-video-sound" onClick={enableAudio}>{blocked && !playing ? '▶ Reproduzir com som' : '🔊 Ativar som'}</button>}
  </aside>
}

function App() {
  const [user, setUser] = useState(null)
  const [firebaseUser, setFirebaseUser] = useState(null)
  const [authLoaded, setAuthLoaded] = useState(false)
  const isAdmin = firebaseUser?.uid === ADMIN_UID
  const needsEmailVerification = Boolean(user && !isAdmin && !firebaseUser?.emailVerified)
  const [listings, setListings] = useState([])
  const [listingsLoading, setListingsLoading] = useState(false)
  const homeRandomRanks = useRef(new Map())
  const [startupListings] = useState(() => orderHomeListings(readStartupPreview(HOME_PREVIEW_KEY), homeRandomRanks.current))
  const [shown, setShown] = useState(startupListings)
  const [shownView, setShownView] = useState(startupListings.length ? HOME_VIEW : null)
  const [catalogStarted, setCatalogStarted] = useState(false)
  const homePageLoaded = useRef(false)
  const listingOpenRequest = useRef(0)
  const [resultTotal, setResultTotal] = useState(null)
  const [resultsRevision, setResultsRevision] = useState(0)
  const [loadingResults, setLoadingResults] = useState(firebaseReady)
  const [filterCity, setFilterCity] = useState('')
  const [filterCityInput, setFilterCityInput] = useState('')
  const [filterCities, setFilterCities] = useState([])
  const [filterCitiesOpen, setFilterCitiesOpen] = useState(false)
  const [backupStatus, setBackupStatus] = useState('')
  const backupInput = useRef(null)
  const [stats, setStats] = useState(0)
  const [statsLoading, setStatsLoading] = useState(false)
  const [newPassword, setNewPassword] = useState('')
  const [currentPassword, setCurrentPassword] = useState('')
  const resultRequest = useRef(0)
  const pageCursors = useRef({ searchKey: null, revision: null, cursors: [] })
  const searchTimer = useRef(null)

  // Cidade da publicidade é independente do filtro de busca de veículos.
  const [cityDialogOpen, setCityDialogOpen] = useState(() => {
    try { return !localStorage.getItem(VISITOR_CITY_KEY) && localStorage.getItem(VISITOR_CITY_DISMISSED_KEY) !== '1' }
    catch { return true }
  })
  const [cityChoiceText, setCityChoiceText] = useState('')
  const [cityChoiceSelected, setCityChoiceSelected] = useState(null)
  const [cityChoiceOptions, setCityChoiceOptions] = useState([])
  const [cityChoiceMenuOpen, setCityChoiceMenuOpen] = useState(false)
  const [cityChoiceLoading, setCityChoiceLoading] = useState(false)
  const [cityChoiceError, setCityChoiceError] = useState('')
  // Impede que uma resposta tardia do IP sobrescreva a cidade que a pessoa começou a digitar.
  const cityChoiceTouchedRef = useRef(false)
  const cityConfirmedRef = useRef(false)
  const [visitorPlace, setVisitorPlace] = useState(initialVisitorPlace)
  const [promoVideos, setPromoVideos] = useState([])
  const [promoLoaded, setPromoLoaded] = useState(false)
  const [promoCanStart, setPromoCanStart] = useState(false)
  const [visitorPlaceReady, setVisitorPlaceReady] = useState(Boolean(visitorPlace))
  const [promoClosed, setPromoClosed] = useState(false)
  const [promoName, setPromoName] = useState('')
  const [promoState, setPromoState] = useState('')
  const [promoCity, setPromoCity] = useState('')
  const [promoUrl, setPromoUrl] = useState('')
  const [promoStart, setPromoStart] = useState('')
  const [promoEnd, setPromoEnd] = useState('')
  const [editingPromoId, setEditingPromoId] = useState(null)
  const [campaigns, setCampaigns] = useState(() => readStartupPreview(BANNER_PREVIEW_KEY))
  const [bannersSettled, setBannersSettled] = useState(false)
  const [horizontalSettledKey, setHorizontalSettledKey] = useState(null)
  const [secondaryContentReady, setSecondaryContentReady] = useState(!firebaseReady)
  const [campaignAdminStatus, setCampaignAdminStatus] = useState('loading')
  const [campaignName, setCampaignName] = useState('')
  const [campaignCity, setCampaignCity] = useState('')
  const [campaignState, setCampaignState] = useState('')
  const [campaignPosition, setCampaignPosition] = useState('horizontal')
  const [campaignImage, setCampaignImage] = useState('')
  const [campaignMobileImage, setCampaignMobileImage] = useState('')
  const [campaignUrl, setCampaignUrl] = useState('')
  const [campaignStart, setCampaignStart] = useState('')
  const [campaignEnd, setCampaignEnd] = useState('')
  const [editingCampaignId, setEditingCampaignId] = useState(null)
  const [search, setSearch] = useState('')
  const [querySearch, setQuerySearch] = useState('')
  const [page, setPage] = useState(1)
  const [selected, setSelected] = useState(null)
  const resultView = JSON.stringify([filterCity, querySearch, page])
  // Permite abrir diretamente o anuncio que foi compartilhado no e-mail.
  // Não depende de aparecer na primeira pagina da vitrine ou de filtros ativos.
  useEffect(() => {
    if (!firebaseReady) return
    const listingId = new URLSearchParams(window.location.search).get('anuncio')
    if (!listingId) return
    // Evita URLs malformadas e IDs inesperadamente grandes.
    if (!/^[A-Za-z0-9]{1,128}$/.test(listingId)) return
    let active = true
    getDoc(doc(db, 'listings', listingId))
      .then(snapshot => {
        if (!active) return
        if (snapshot.exists()) {
          setSelected({ id: snapshot.id, ...snapshot.data() })
          setSelectedPhotoIndex(0)
        } else {
          setNotice('Este anúncio não está mais disponível.')
        }
      })
      .catch(error => {
        console.error('Falha ao abrir anúncio pelo link:', error)
        if (active) setNotice('Não foi possível abrir este anúncio. Tente novamente.')
      })
    return () => { active = false }
  }, [])
  const [modal, setModal] = useState('')
  const [busy, setBusy] = useState(false)
  const [notice, setNotice] = useState('')
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [verificationSending, setVerificationSending] = useState(false)
  const [title, setTitle] = useState('')
  const [description, setDescription] = useState('')
  const [price, setPrice] = useState('')
  const [editingListing, setEditingListing] = useState(null)
  const [vehicleType, setVehicleType] = useState('electric')
  const [manufactureYear, setManufactureYear] = useState('')
  const [modelYear, setModelYear] = useState('')
  const [selectedPhotoIndex, setSelectedPhotoIndex] = useState(0)
  const [photos, setPhotos] = useState([])
  const [photoPreviews, setPhotoPreviews] = useState([])
  const [uf, setUf] = useState('')
  const [city, setCity] = useState('')
  const [statesList, setStatesList] = useState([])
  const [citiesList, setCitiesList] = useState([])
  const [citiesLoading, setCitiesLoading] = useState(false)
  const [proposal, setProposal] = useState('')
  const [proposalEmail, setProposalEmail] = useState('')

  useEffect(() => {
    if (!firebaseReady) {
      setNotice('Não foi possível iniciar o serviço de anúncios. Tente novamente mais tarde.')
      return
    }
    const unsubscribe = onAuthStateChanged(auth, current => {
      setFirebaseUser(current)
      setUser(current && !current.isAnonymous ? { uid: current.uid, email: current.email } : null)
      setAuthLoaded(true)
      if (!current) signInAnonymously(auth).catch(error => {
        console.error(error)
        setNotice('Não foi possível conectar ao serviço de anúncios. Verifique sua internet e tente novamente.')
      })
    })
    return unsubscribe
  }, [])

  useEffect(() => {
    // Sem solicitação de GPS, tanto no celular quanto no computador.
    // Uma cidade escolhida manualmente sempre tem prioridade sobre o IP.
    if (visitorPlace) {
      if (cityDialogOpen) setCityChoiceText(current => current || `${visitorPlace.city} - ${visitorPlace.state}`)
      return
    }
    let active = true
    const controller = new AbortController()
    const timeout = setTimeout(() => controller.abort(), 6000)
    fetch('https://ipwho.is/', { signal: controller.signal })
      .then(r => { if (!r.ok) throw Error('IP indisponível'); return r.json() })
      .then(data => {
        if (!active || cityConfirmedRef.current || data.error || data.country_code !== 'BR' || !data.city || !/^[A-Z]{2}$/.test(data.region_code || '')) return
        try { if (localStorage.getItem(VISITOR_CITY_KEY)) return } catch {}
        const place = { city: String(data.city).trim(), state: data.region_code }
        if (!isVisitorPlace(place)) return
        try {
          sessionStorage.setItem(IP_CITY_CACHE_KEY, JSON.stringify({ place, expiresAt: Date.now() + IP_CITY_CACHE_MS }))
        } catch {}
        setVisitorPlace(place)
        if (!cityChoiceTouchedRef.current) setCityChoiceText(current => current || `${place.city} - ${place.state}`)
        // A sugestão por IP não é uma confirmação manual.
      })
      .catch(error => { if (active) console.warn('Cidade aproximada por IP indisponível:', error) })
      .finally(() => { clearTimeout(timeout); if (active) setVisitorPlaceReady(true) })
    return () => { active = false; clearTimeout(timeout); controller.abort() }
  }, [])

  useEffect(() => {
    if (!cityDialogOpen || cityChoiceOptions.length) return
    let active = true
    const controller = new AbortController()
    setCityChoiceLoading(true)
    fetch('https://servicodados.ibge.gov.br/api/v1/localidades/municipios', { signal: controller.signal })
      .then(r => { if (!r.ok) throw Error('Municípios indisponíveis'); return r.json() })
      .then(data => {
        if (!active) return
        const options = data.map(item => ({
          city: item.nome,
          state: item.microrregiao?.mesorregiao?.UF?.sigla || item['regiao-imediata']?.['regiao-intermediaria']?.UF?.sigla || ''
        })).filter(item => /^[A-Z]{2}$/.test(item.state))
        setCityChoiceOptions(options)
        setCityChoiceError('')
      })
      .catch(error => { if (active && error.name !== 'AbortError') { console.warn('Lista de municípios indisponível:', error); setCityChoiceError('Não foi possível carregar as cidades. Tente novamente.') } })
      .finally(() => { if (active) setCityChoiceLoading(false) })
    return () => { active = false; controller.abort() }
  }, [cityDialogOpen, cityChoiceOptions.length])

  function openCityDialog() {
    cityChoiceTouchedRef.current = false
    setCityChoiceText(visitorPlace ? `${visitorPlace.city} - ${visitorPlace.state}` : '')
    setCityChoiceSelected(null)
    setCityChoiceError('')
    setCityChoiceMenuOpen(false)
    setCityDialogOpen(true)
  }

  function closeCityDialog() {
    // Ao fechar sem escolher, o IP já foi consultado; se falhou, permanece publicidade nacional.
    try { if (!localStorage.getItem(VISITOR_CITY_KEY)) localStorage.setItem(VISITOR_CITY_DISMISSED_KEY, '1') } catch {}
    setCityDialogOpen(false)
    setCityChoiceMenuOpen(false)
  }

  function confirmCityChoice() {
    const input = normalizePlace(cityChoiceText)
    const chosen = cityChoiceSelected && normalizePlace(`${cityChoiceSelected.city} - ${cityChoiceSelected.state}`) === input
      ? cityChoiceSelected
      : cityChoiceOptions.find(item => normalizePlace(`${item.city} - ${item.state}`) === input)
    if (!chosen) {
      setCityChoiceError('Selecione uma cidade da lista para confirmar.')
      setCityChoiceMenuOpen(true)
      return
    }
    cityConfirmedRef.current = true
    setVisitorPlace(chosen)
    setVisitorPlaceReady(true)
    setPromoClosed(false)
    try {
      localStorage.setItem(VISITOR_CITY_KEY, JSON.stringify(chosen))
      localStorage.removeItem(VISITOR_CITY_DISMISSED_KEY)
    } catch {}
    setCityChoiceError('')
    setCityChoiceMenuOpen(false)
    setCityDialogOpen(false)
  }

  const cityChoiceMatches = useMemo(() => {
    const phrase = normalizePlace(cityChoiceText)
    if (!phrase || !cityChoiceMenuOpen) return []
    const starts = [], others = []
    for (const item of cityChoiceOptions) {
      const full = normalizePlace(`${item.city} - ${item.state}`)
      const name = normalizePlace(item.city)
      if (name.startsWith(phrase) || full.startsWith(phrase)) starts.push(item)
      else if (full.includes(phrase)) others.push(item)
      if (starts.length >= 15) break
    }
    return [...starts, ...others].slice(0, 15)
  }, [cityChoiceText, cityChoiceOptions, cityChoiceMenuOpen])

  useEffect(() => {
    if (!firebaseReady) return
    let current = true
    setCampaignAdminStatus('loading')
    const allCampaigns = collection(db, 'campaigns')
    const publicCampaigns = query(allCampaigns, where('active', '==', true))
    getDocs(isAdmin ? allCampaigns : publicCampaigns)
      .then(snapshot => {
        if (!current) return
        const savedCampaigns = snapshot.docs.map(d => ({ id: d.id, ...d.data() }))
        setCampaigns(savedCampaigns)
        if (!snapshot.metadata.fromCache) saveBannerPreview(savedCampaigns)
        if (isAdmin) setCampaignAdminStatus('ready')
      })
      .catch(error => {
        if (!current) return
        console.warn('Publicidade indisponível:', error)
        if (isAdmin) setCampaignAdminStatus('error')
      })
      .finally(() => { if (current) setBannersSettled(true) })
    return () => { current = false }
  }, [isAdmin])

  useEffect(() => {
    if (!catalogStarted || !bannersSettled || !promoLoaded) return
    // O MP4 começa depois da primeira fileira e da consulta dos banners.
    const timeout = setTimeout(() => setPromoCanStart(true), 700)
    return () => clearTimeout(timeout)
  }, [catalogStarted, bannersSettled, promoLoaded])

  useEffect(() => {
    if (!firebaseReady) { setPromoLoaded(true); return }
    if (!secondaryContentReady) return
    let active = true
    getDocs(collection(db, 'videoCampaigns'))
      .then(snapshot => { if (active) setPromoVideos(snapshot.docs.map(d => ({ id: d.id, ...d.data() }))) })
      .catch(error => console.warn('Vídeos promocionais indisponíveis:', error))
      .finally(() => { if (active) setPromoLoaded(true) })
    return () => { active = false }
  }, [secondaryContentReady])

  useEffect(() => {
    if (!filterCitiesOpen || filterCities.length) return
    fetch('https://servicodados.ibge.gov.br/api/v1/localidades/municipios')
      .then(r => { if (!r.ok) throw Error('IBGE indisponível'); return r.json() })
      .then(data => setFilterCities(data.map(c => ({
        city: c.nome, state: c.microrregiao?.mesorregiao?.UF?.sigla || c['regiao-imediata']?.['regiao-intermediaria']?.UF?.sigla || ''
      })).filter(c => c.state).sort((a,b) => a.city.localeCompare(b.city, 'pt-BR'))))
      .catch(() => setNotice('Não foi possível carregar as cidades do IBGE.'))
  }, [filterCitiesOpen, filterCities.length])

  useEffect(() => {
    if (!firebaseReady) return
    // Cada carregamento da pagina conta uma visita, inclusive atualizacoes F5.
    // Evita duplicacao do useEffect no React StrictMode durante desenvolvimento.
    if (window.__soeletricosVisitSent) return
    window.__soeletricosVisitSent = true
    addDoc(collection(db, 'visits'), { createdAt: serverTimestamp() })
      .catch(error => console.warn('Contagem de visitas indisponível:', error))
  }, [])

  async function indexExistingListings() {
    if (!isAdmin) return
    if (!confirm('Indexar títulos dos anúncios existentes? Nenhuma foto ou anúncio será apagado.')) return
    setBusy(true)
    try {
      const snap = await getDocs(collection(db, 'listings'))
      let updated = 0
      for (const d of snap.docs) {
        const words = titleSearchIndex(d.data().title)
        if (JSON.stringify(d.data().titleWords || []) !== JSON.stringify(words)) {
          await updateDoc(d.ref, { titleWords: words })
          updated++
        }
      }
      setNotice(`${updated} anúncios indexados. Atualize a pesquisa.`)
    } catch (error) { console.error(error); setNotice('Não foi possível atualizar a pesquisa dos anúncios. Tente novamente.') }
    finally { setBusy(false) }
  }

  // Exporta todos os anúncios, incluindo fotos em base64 e IDs originais.
  // Não inclui documentos privados, contas de usuários ou propostas.
  async function downloadBackup() {
    if (!isAdmin || busy) return
    setBusy(true)
    setBackupStatus('Preparando backup...')
    try {
      const records = []
      let cursor = null
      while (true) {
        const q = query(collection(db, 'listings'), orderBy(documentId()), ...(cursor ? [startAfter(cursor)] : []), limit(100))
        const snap = await getDocs(q)
        for (const d of snap.docs) {
          const data = d.data()
          records.push({ id: d.id, ...data, createdAt: data.createdAt?.toDate?.()?.toISOString() || null })
        }
        setBackupStatus(`Preparando backup: ${records.length} anúncios...`)
        if (snap.size < 100) break
        cursor = snap.docs[snap.docs.length - 1]
      }
      const payload = { format: 'soeletricos-listings-backup', version: 1, exportedAt: new Date().toISOString(), count: records.length, listings: records }
      const blob = new Blob([JSON.stringify(payload)], { type: 'application/json' })
      const url = URL.createObjectURL(blob)
      const link = document.createElement('a')
      link.href = url
      link.download = `soeletricos-backup-${new Date().toISOString().slice(0, 10)}.json`
      document.body.appendChild(link); link.click(); link.remove()
      setTimeout(() => URL.revokeObjectURL(url), 60000)
      setBackupStatus(`Backup de ${records.length} anúncios gerado. Guarde o arquivo em local seguro.`)
    } catch (error) {
      console.error(error)
      setBackupStatus('Falha no backup. Não utilize um arquivo incompleto; tente novamente.')
    } finally { setBusy(false) }
  }

  // Restaura somente documentos ausentes, com o mesmo ID e proprietário.
  // Uma transação impede sobrescrever anúncios publicados entre a verificação e a gravação.
  async function restoreBackup(event) {
    const file = event.target.files?.[0]
    event.target.value = ''
    if (!file || !isAdmin || busy) return
    setBusy(true)
    try {
      const payload = JSON.parse(await file.text())
      if (payload.format !== 'soeletricos-listings-backup' || payload.version !== 1 ||
          !Array.isArray(payload.listings) || payload.count !== payload.listings.length) {
        throw new Error('Arquivo não é um backup válido do Só Elétricos.')
      }
      if (new Set(payload.listings.map(x => x.id)).size !== payload.listings.length) throw new Error('IDs duplicados no backup.')
      if (!confirm(`O arquivo contém ${payload.listings.length} anúncios. Restaurar SOMENTE os anúncios que ainda não estão no site? Anúncios atuais não serão apagados nem sobrescritos. A restauração consome gravações e pode ser retomada com o mesmo arquivo.`)) return
      let restored = 0, skipped = 0
      for (const item of payload.listings) {
        if (!item || typeof item.id !== 'string' || !/^[a-zA-Z0-9]{1,100}$/.test(item.id) ||
            typeof item.ownerUid !== 'string' || !item.ownerUid ||
            typeof item.title !== 'string' || typeof item.description !== 'string' ||
            !Array.isArray(item.photoUrls) || item.photoUrls.length > MAX_LISTING_PHOTOS ||
            !item.photoUrls.every(x => typeof x === 'string') ||
            typeof item.price !== 'number' || !Number.isFinite(item.price) || item.price <= 0 ||
            typeof item.city !== 'string' || typeof item.state !== 'string' ||
            !['electric', 'hybrid'].includes(item.vehicleType) ||
            ((item.manufactureYear != null || item.modelYear != null) &&
             (!Number.isInteger(item.manufactureYear) || !Number.isInteger(item.modelYear) ||
              item.manufactureYear < 1900 || item.manufactureYear > 2100 ||
              item.modelYear < 1900 || item.modelYear > 2100))) {
          throw new Error(`Registro inválido no backup (${restored + skipped + 1}).`)
        }
        const ref = doc(db, 'listings', item.id)
        const data = {
          title: item.title, titleWords: titleSearchIndex(item.title), description: item.description,
          price: item.price, city: item.city, state: item.state, photoUrls: item.photoUrls,
          vehicleType: item.vehicleType, ownerUid: item.ownerUid,
          ...(item.manufactureYear != null ? { manufactureYear: item.manufactureYear, modelYear: item.modelYear } : {}),
          createdAt: item.createdAt ? Timestamp.fromDate(new Date(item.createdAt)) : serverTimestamp()
        }
        const inserted = await runTransaction(db, async tx => {
          const existing = await tx.get(ref)
          if (existing.exists()) return false
          tx.set(ref, data)
          return true
        })
        if (inserted) restored++; else skipped++
        if ((restored + skipped) % 20 === 0) setBackupStatus(`Restauração: ${restored} recuperados, ${skipped} já existentes...`)
      }
      setBackupStatus(`Concluído: ${restored} anúncios recuperados e ${skipped} já existentes. Os contatos privados não fazem parte deste backup.`)
      await loadListings()
      setResultsRevision(n => n + 1)
    } catch (error) {
      console.error(error)
      setBackupStatus(`Restauração interrompida: ${friendlyError(error, 'não foi possível recuperar todos os anúncios')}. Você pode repetir o mesmo arquivo; anúncios existentes serão ignorados.`)
    } finally { setBusy(false) }
  }

  async function loadStats() {
    if (!isAdmin) return
    setStatsLoading(true)
    try {
      // Agregação no servidor: não baixa documentos individuais de visitas.
      const snap = await getCountFromServer(collection(db, 'visits'))
      setStats(snap.data().count)
    } catch (error) { console.error(error); setNotice('Não foi possível consultar o total de visitas.') }
    finally { setStatsLoading(false) }
  }

  async function recoverPassword() {
    if (!email.trim()) return setNotice('Informe seu e-mail para receber o link de recuperação.')
    try {
      auth.languageCode = 'pt-BR'
      await sendPasswordResetEmail(auth, email.trim())
      setNotice('Se o e-mail estiver cadastrado, você receberá instruções para redefinir sua senha.')
    } catch (error) { console.error(error); setNotice('Não foi possível solicitar a recuperação de senha.') }
  }

  async function changePassword() {
    if (!user || !currentPassword || newPassword.length < 6) return setNotice('Informe a senha atual e uma nova senha de pelo menos 6 caracteres.')
    setBusy(true)
    try {
      await reauthenticateWithCredential(auth.currentUser, EmailAuthProvider.credential(user.email, currentPassword))
      await updatePassword(auth.currentUser, newPassword)
      setCurrentPassword(''); setNewPassword(''); setModal('')
      setNotice('Senha alterada com sucesso.')
    } catch (error) { console.error(error); setNotice('Não foi possível alterar a senha. Confira a senha atual.') }
    finally { setBusy(false) }
  }

  // Em cada espaço, campanhas da cidade do visitante têm prioridade.
  // Quando não há campanha local ativa e dentro do prazo, usa a campanha nacional.
  // O código interno BR + Todas mantém compatibilidade com as regras já publicadas
  // no Firestore (state de dois caracteres e city não vazia).
  const localCampaigns = useMemo(() => {
    const now = Date.now()
    const available = campaigns.filter(c => c.active === true
      && (!c.startDate || new Date(c.startDate + 'T00:00:00').getTime() <= now)
      && (!c.endDate || new Date(c.endDate + 'T23:59:59').getTime() >= now))
    return ['horizontal', 'left', 'right'].flatMap(position => {
      const inPosition = available.filter(c => c.position === position)
      const local = visitorPlace ? inPosition.filter(c =>
        normalizePlace(c.city) === normalizePlace(visitorPlace.city)
        && normalizePlace(c.state) === normalizePlace(visitorPlace.state)) : []
      return local.length ? local : inPosition.filter(c =>
        normalizePlace(c.city) === 'todas' && c.state === 'BR')
    })
  }, [campaigns, visitorPlace])

  const initialHorizontal = localCampaigns.find(c => c.position === 'horizontal')
  const horizontalIsReady = initialHorizontal
    ? horizontalSettledKey === horizontalBannerKey(initialHorizontal)
    : bannersSettled && (visitorPlaceReady || !campaigns.some(c => c.position === 'horizontal' && c.active === true))

  useEffect(() => {
    if (secondaryContentReady) return
    const timer = setTimeout(() => setSecondaryContentReady(true), MAX_BANNER_WAIT_MS)
    return () => clearTimeout(timer)
  }, [secondaryContentReady])

  useEffect(() => {
    if (horizontalIsReady) setSecondaryContentReady(true)
  }, [horizontalIsReady])

  const activePromoVideo = useMemo(() => {
    // Aguarda a confirmação da cidade (ou o fechamento pelo X) antes de escolher
    // o vídeo. Assim, a campanha nacional não inicia atrás da janela e não é
    // descartada antes de a campanha local correspondente ser selecionada.
    if (!promoCanStart || !visitorPlaceReady || cityDialogOpen || promoClosed) return null
    const now = Date.now()
    const available = promoVideos.filter(c => c.active === true
      && (!c.startDate || new Date(c.startDate + 'T00:00:00').getTime() <= now)
      && (!c.endDate || new Date(c.endDate + 'T23:59:59').getTime() >= now))
    const local = visitorPlace ? available.filter(c =>
      normalizePlace(c.city) === normalizePlace(visitorPlace.city)
      && normalizePlace(c.state) === normalizePlace(visitorPlace.state)) : []
    const national = available.filter(c => c.state === 'BR' && normalizePlace(c.city) === 'todas')
    return (local.length ? local : national)[0] || null
  }, [promoVideos, visitorPlace, visitorPlaceReady, cityDialogOpen, promoClosed, promoCanStart])

  function dismissPromoVideo() {
    setPromoClosed(true)
  }

  function resetPromoForm() {
    setEditingPromoId(null); setPromoName(''); setPromoState(''); setPromoCity('')
    setPromoUrl(''); setPromoStart(''); setPromoEnd('')
  }
  function editPromoVideo(c) {
    setEditingPromoId(c.id)
    setPromoName(c.name || '')
    const national = c.state === 'BR' && normalizePlace(c.city) === 'todas'
    setPromoState(national ? '' : (c.state || ''))
    setPromoCity(national ? '' : (c.city || ''))
    setPromoUrl(c.videoUrl || '')
    setPromoStart(c.startDate || '')
    setPromoEnd(c.endDate || '')
  }
  async function savePromoVideo() {
    if (!isAdmin || busy) return
    const name = promoName.trim()
    const state = promoState.trim().toUpperCase()
    const city = promoCity.trim()
    const national = !state && !city
    if (!name || name.length > 120) return setNotice('Informe o nome do vídeo promocional (até 120 caracteres).')
    if (!national && (!/^[A-Z]{2}$/.test(state) || !city)) return setNotice('Selecione UF e cidade, ou deixe os dois vazios para todo o Brasil.')
    let videoUrl
    try {
      const url = new URL(promoUrl.trim())
      if (url.protocol !== 'https:' || !/\.mp4(?:$|[?#])/i.test(url.href) || url.href.length > 2048) throw Error('URL inválida')
      videoUrl = url.href
    } catch { return setNotice('Informe o endereço HTTPS direto de um vídeo MP4 publicado no site.') }
    if (promoStart && promoEnd && promoEnd < promoStart) return setNotice('A data final não pode ser anterior à inicial.')
    const data = { name, state: national ? 'BR' : state, city: national ? 'Todas' : city, videoUrl, startDate: promoStart, endDate: promoEnd }
    setBusy(true)
    try {
      if (editingPromoId) {
        await updateDoc(doc(db, 'videoCampaigns', editingPromoId), data)
        setPromoVideos(old => old.map(c => c.id === editingPromoId ? { ...c, ...data } : c))
        setNotice('Vídeo promocional atualizado.')
      } else {
        const newData = { ...data, active: true, createdBy: firebaseUser.uid, createdAt: serverTimestamp() }
        const ref = await addDoc(collection(db, 'videoCampaigns'), newData)
        setPromoVideos(old => [...old, { ...newData, id: ref.id }])
        setNotice('Vídeo promocional cadastrado.')
      }
      resetPromoForm()
    } catch (error) { console.error(error); setNotice('Não foi possível salvar o vídeo promocional. Confira os dados e tente novamente.') }
    finally { setBusy(false) }
  }
  async function changePromoVideo(c, active) {
    if (!isAdmin || busy) return
    if (active === null && !confirm('Excluir este vídeo promocional?')) return
    setBusy(true)
    try {
      if (active === null) {
        await deleteDoc(doc(db, 'videoCampaigns', c.id))
        setPromoVideos(old => old.filter(v => v.id !== c.id))
        if (editingPromoId === c.id) resetPromoForm()
      } else {
        await updateDoc(doc(db, 'videoCampaigns', c.id), { active })
        setPromoVideos(old => old.map(v => v.id === c.id ? { ...v, active } : v))
      }
      setNotice('Vídeo promocional atualizado.')
    } catch (error) { console.error(error); setNotice('Não foi possível alterar o vídeo promocional.') }
    finally { setBusy(false) }
  }

  function resetCampaignForm() {
    setEditingCampaignId(null)
    setCampaignName(''); setCampaignCity(''); setCampaignState('')
    setCampaignPosition('horizontal'); setCampaignImage(''); setCampaignMobileImage('')
    setCampaignUrl(''); setCampaignStart(''); setCampaignEnd('')
  }

  function editCampaign(c) {
    setEditingCampaignId(c.id)
    setCampaignName(c.name || '')
    const nationwide = c.state === 'BR' && normalizePlace(c.city) === 'todas'
    setCampaignCity(nationwide ? '' : (c.city || ''))
    setCampaignState(nationwide ? '' : (c.state || ''))
    setCampaignPosition(c.position || 'horizontal')
    setCampaignImage(c.imageUrl || '')
    setCampaignMobileImage(c.mobileImageUrl || '')
    setCampaignUrl(c.destinationUrl || '')
    setCampaignStart(c.startDate || '')
    setCampaignEnd(c.endDate || '')
    setNotice('Editando publicidade: ' + (c.name || 'sem nome'))
  }

  async function saveCampaign() {
    if (!isAdmin || busy) return
    const name = campaignName.trim(), enteredCity = campaignCity.trim(), enteredState = campaignState.trim().toUpperCase()
    // Nacional: dois campos vazios na interface; BR/Todas apenas no Firestore.
    const nationwide = !enteredCity && !enteredState
    const city = nationwide ? 'Todas' : enteredCity
    const state = nationwide ? 'BR' : enteredState
    let imageUrl, destinationUrl, mobileImageUrl
    try {
      imageUrl = new URL(campaignImage.trim())
      destinationUrl = new URL(campaignUrl.trim())
      if (imageUrl.protocol !== 'https:' || destinationUrl.protocol !== 'https:') throw Error('HTTPS obrigatório')
      if (campaignMobileImage.trim()) {
        mobileImageUrl = new URL(campaignMobileImage.trim())
        if (mobileImageUrl.protocol !== 'https:') throw Error('HTTPS obrigatório')
      }
    } catch { return setNotice('Informe links HTTPS válidos para a imagem/GIF e o destino.') }
    if (!name) return setNotice('Informe o anunciante.')
    if (!nationwide && (!/^[A-Z]{2}$/.test(enteredState) || !enteredCity)) return setNotice('Para campanha local, selecione o estado e a cidade. Para publicidade nacional, deixe ambos vazios.')
    if (campaignStart && campaignEnd && campaignEnd < campaignStart) return setNotice('A data final não pode ser anterior à inicial.')
    setBusy(true)
    try {
      const data = {
        name, city, state, position: campaignPosition,
        imageUrl: imageUrl.href,
        mobileImageUrl: mobileImageUrl ? mobileImageUrl.href : '',
        destinationUrl: destinationUrl.href,
        startDate: campaignStart, endDate: campaignEnd
      }
      if (editingCampaignId) {
        await updateDoc(doc(db, 'campaigns', editingCampaignId), data)
        setCampaigns(old => old.map(c => c.id === editingCampaignId ? { ...c, ...data } : c))
        setNotice('Publicidade atualizada com sucesso.')
      } else {
        const newCampaign = { ...data, active: true, createdBy: firebaseUser.uid, createdAt: serverTimestamp() }
        const ref = await addDoc(collection(db, 'campaigns'), newCampaign)
        setCampaigns(old => [...old, { ...newCampaign, id: ref.id }])
        setNotice('Publicidade cadastrada com sucesso!')
      }
      invalidateStartupPreview(BANNER_PREVIEW_KEY)
      resetCampaignForm()
    } catch (error) { console.error(error); setNotice('Não foi possível salvar a publicidade. Confira os dados e tente novamente.') }
    finally { setBusy(false) }
  }

  async function changeCampaign(c, active) {
    if (!isAdmin) return
    try {
      if (active === null) {
        if (!confirm('Excluir esta publicidade?')) return
        await deleteDoc(doc(db, 'campaigns', c.id))
        setCampaigns(old => old.filter(x => x.id !== c.id))
        if (editingCampaignId === c.id) resetCampaignForm()
      } else {
        await updateDoc(doc(db, 'campaigns', c.id), { active })
        setCampaigns(old => old.map(x => x.id === c.id ? { ...x, active } : x))
      }
      invalidateStartupPreview(BANNER_PREVIEW_KEY)
    } catch (error) { console.error(error); setNotice('Não foi possível atualizar a publicidade.') }
  }

  useEffect(() => {
    fetch('https://servicodados.ibge.gov.br/api/v1/localidades/estados?orderBy=nome')
      .then(response => { if (!response.ok) throw new Error('Falha ao carregar estados'); return response.json() })
      .then(data => setStatesList(data))
      .catch(error => { console.error(error); setNotice('Não foi possível carregar a lista de estados. Verifique sua conexão e tente novamente.') })
  }, [])

  useEffect(() => {
    if (!/^[A-Z]{2}$/.test(uf)) { setCitiesList([]); setCity(''); return }
    setCitiesLoading(true)
    setCity('')
    const controller = new AbortController()
    fetch(`https://servicodados.ibge.gov.br/api/v1/localidades/estados/${uf}/municipios?orderBy=nome`, { signal: controller.signal })
      .then(response => { if (!response.ok) throw new Error('Falha ao carregar municípios'); return response.json() })
      .then(data => {
        if (controller.signal.aborted) return
        setCitiesList(data)
        if (editingListing?.state === uf && editingListing?.city) setCity(editingListing.city)
      })
      .catch(error => { if (error.name === 'AbortError') return; console.error(error); setCitiesList([]); setNotice('Não foi possível carregar os municípios. Tente selecionar o estado novamente.') })
      .finally(() => { if (!controller.signal.aborted) setCitiesLoading(false) })
    return () => controller.abort()
  }, [uf])

  async function loadListings() {
    if (!firebaseReady || !firebaseUser) return
    setListingsLoading(true)
    try {
      const constraints = isAdmin ? [] : [where('ownerUid', '==', firebaseUser.uid)]
      const snap = await getDocs(query(collection(db, 'listings'), ...constraints))
      setListings(snap.docs.map(d => ({ id: d.id, ...d.data() })))
    } catch (error) { console.error(error); setNotice('Não foi possível carregar os anúncios da conta.') }
    finally { setListingsLoading(false) }
  }

  // A contagem é independente da consulta que preenche a página.
  useEffect(() => {
    if (!firebaseReady || !secondaryContentReady) return
    const requestId = ++resultRequest.current
    const isCurrent = () => requestId === resultRequest.current
    const searchKey = JSON.stringify([filterCity, querySearch])
    if (pageCursors.current.searchKey !== searchKey) setResultTotal(null)
    if (pageCursors.current.searchKey !== searchKey || pageCursors.current.revision !== resultsRevision) {
      pageCursors.current = { searchKey, revision: resultsRevision, cursors: [] }
    }
    const { cursors } = pageCursors.current

    async function loadResults() {
      let firstRowShown = false
      setLoadingResults(true)
      try {
        const tokens = titleTokens(querySearch)
        const constraints = [where('createdAt', '>=', new Date(NEW_LISTINGS_FROM))]
        if (filterCity) {
          const [state, ...cityParts] = filterCity.split('|')
          constraints.push(where('state', '==', state), where('city', '==', cityParts.join('|')))
        }
        if (tokens.length) constraints.push(where('titleWords', 'array-contains', titleSearchKey(tokens)))
        const base = query(collection(db, 'listings'), ...constraints)
        const ordered = query(base, orderBy('createdAt', 'desc'))

        if (tokens.length <= 2) {
          const readPage = (cursor, size = PAGE_SIZE) =>
            getDocs(query(ordered, ...(cursor ? [startAfter(cursor)] : []), limit(size)))
          const mapListings = snapshot => snapshot.docs.map(d => ({ id: d.id, ...d.data() }))
          const home = resultView === HOME_VIEW
          const pageRequest = (async () => {
            if (home && !homePageLoaded.current) {
              const first = await readPage(null, FIRST_ROW_SIZE)
              if (!isCurrent()) return []
              const firstRow = orderHomeListings(mapListings(first), homeRandomRanks.current)
              firstRowShown = true
              setShown(firstRow)
              setShownView(resultView)
              setLoadingResults(false)
              setCatalogStarted(true)
              if (!first.metadata.fromCache) saveHomePreview(firstRow)

              const lastFirst = first.docs.at(-1)
              if (firstRow.length < FIRST_ROW_SIZE) {
                cursors[0] = lastFirst
                return firstRow
              }
              const rest = await readPage(lastFirst, PAGE_SIZE - FIRST_ROW_SIZE)
              if (!isCurrent()) return []
              cursors[0] = rest.docs.at(-1) || lastFirst
              const homeItems = orderHomeListings([...firstRow, ...mapListings(rest)], homeRandomRanks.current)
              if (!first.metadata.fromCache && !rest.metadata.fromCache) saveHomePreview(homeItems)
              return homeItems
            }

            for (let i = cursors.length + 1; i < page; i++) {
              const skipped = await readPage(cursors[i - 2])
              if (!isCurrent() || !skipped.docs.length) return []
              cursors[i - 1] = skipped.docs.at(-1)
            }
            const snap = await readPage(cursors[page - 2])
            if (!isCurrent()) return []
            if (snap.docs.length) cursors[page - 1] = snap.docs.at(-1)
            const found = mapListings(snap)
            if (!home) return found
            const homeItems = orderHomeListings(found, homeRandomRanks.current)
            if (!snap.metadata.fromCache) saveHomePreview(homeItems)
            return homeItems
          })()

          getCountFromServer(base)
            .then(snapshot => { if (isCurrent()) setResultTotal(snapshot.data().count) })
            .catch(error => { if (isCurrent()) console.warn('Contagem de anúncios indisponível:', error) })

          const found = await pageRequest
          if (isCurrent()) {
            if (home) homePageLoaded.current = true
            setShown(found)
            setShownView(resultView)
          }
          return
        }

        // Para 3+ termos, verifica somente candidatos da primeira dupla.
        let total = 0
        const found = []
        let cursor = null
        do {
          const snap = await getDocs(query(ordered, ...(cursor ? [startAfter(cursor)] : []), limit(100)))
          if (!isCurrent()) return
          if (!snap.size) break
          for (const d of snap.docs) {
            const item = { id: d.id, ...d.data() }
            if (matchesTitle(item, tokens)) {
              if (total >= (page - 1) * PAGE_SIZE && found.length < PAGE_SIZE) found.push(item)
              total++
            }
          }
          cursor = snap.docs[snap.docs.length - 1]
          if (snap.size < 100) break
        } while (true)
        setResultTotal(total)
        setShown(found)
        setShownView(resultView)
      } catch (error) {
        if (!isCurrent()) return
        console.error(error)
        if (!firstRowShown) setShown([])
        setNotice('Não foi possível concluir a busca de anúncios. Tente novamente em instantes.')
      } finally {
        if (isCurrent()) {
          setLoadingResults(false)
          setCatalogStarted(true)
        }
      }
    }

    loadResults()
    return () => { resultRequest.current++ }
  }, [querySearch, filterCity, page, resultsRevision, resultView, secondaryContentReady])

  async function openListing(item) {
    const requestId = ++listingOpenRequest.current
    if (!item.previewOnly) {
      setSelected(item)
      setSelectedPhotoIndex(0)
      return
    }
    try {
      const snapshot = await getDoc(doc(db, 'listings', item.id))
      if (requestId !== listingOpenRequest.current) return
      if (snapshot.exists()) {
        setSelected({ id: snapshot.id, ...snapshot.data() })
        setSelectedPhotoIndex(0)
      } else {
        invalidateStartupPreview(HOME_PREVIEW_KEY)
        setShown(current => current.filter(listing => listing.id !== item.id || !listing.previewOnly))
        setNotice('Este anúncio não está mais disponível.')
      }
    } catch (error) {
      console.warn('Falha ao abrir detalhes do anúncio:', error)
      if (requestId === listingOpenRequest.current) setNotice('Não foi possível carregar os detalhes deste anúncio.')
    }
  }

  const pages = Math.max(1, Math.ceil((resultTotal ?? 0) / PAGE_SIZE))
  useEffect(() => () => clearTimeout(searchTimer.current), [])

  function applySearch(value) {
    clearTimeout(searchTimer.current)
    setQuerySearch(value)
    setPage(1)
  }

  function doSearch(value) {
    setSearch(value)
    clearTimeout(searchTimer.current)
    searchTimer.current = setTimeout(() => applySearch(value), 250)
  }

  async function resendVerification() {
    const current = auth.currentUser
    if (!current || current.isAnonymous || current.uid === ADMIN_UID || current.emailVerified) return
    setVerificationSending(true)
    try {
      auth.languageCode = 'pt-BR'
      await sendEmailVerification(current)
      setNotice('Enviamos um novo link de confirmação. Confira sua caixa de entrada e a pasta de spam.')
    } catch (error) {
      console.error('Erro ao reenviar confirmação:', error)
      setNotice(error.code === 'auth/too-many-requests'
        ? 'Muitas solicitações de confirmação. Tente novamente mais tarde.'
        : 'Não foi possível reenviar o e-mail de confirmação. Tente novamente mais tarde.')
    } finally { setVerificationSending(false) }
  }

  async function checkEmailVerification() {
    const current = auth.currentUser
    if (!current || current.isAnonymous) return setNotice('Entre na sua conta para confirmar o e-mail.')
    setVerificationSending(true)
    try {
      await current.reload()
      await current.getIdToken(true)
      setFirebaseUser({ ...current, uid: current.uid, email: current.email, emailVerified: current.emailVerified, isAnonymous: current.isAnonymous })
      if (current.emailVerified || current.uid === ADMIN_UID) {
        setModal('')
        setNotice('E-mail confirmado! Sua conta está liberada para publicar anúncios.')
      } else {
        setNotice('Seu e-mail ainda não foi confirmado. Abra o link recebido e tente novamente.')
      }
    } catch (error) {
      console.error('Erro ao consultar confirmação:', error)
      setNotice('Não foi possível verificar a confirmação agora. Tente novamente.')
    } finally { setVerificationSending(false) }
  }

  async function register() {
    if (!email.trim() && !password) return setNotice('preencha e-mail e senha e clique criar conta')
    if (email.trim() && !password) return setNotice('preencha a senha e clique novamente em criar conta')
    if (!email.trim() || !/^\S+@\S+\.\S+$/.test(email.trim())) return setNotice('Informe um e-mail válido.')
    if (password.length < 6) return setNotice('A senha precisa ter pelo menos 6 caracteres.')
    setBusy(true)
    try {
      const credential = await createUserWithEmailAndPassword(auth, email.trim().toLowerCase(), password)
      auth.languageCode = 'pt-BR'
      let emailSent = false
      try {
        await sendEmailVerification(credential.user)
        emailSent = true
      } catch (verificationError) {
        console.error('Conta criada, mas envio de confirmação falhou:', verificationError)
      }
      setModal('verifyEmail'); setEmail(''); setPassword('')
      setNotice(emailSent
        ? 'Conta criada! Enviamos um link de confirmação para seu e-mail. Confirme antes de publicar.'
        : 'Conta criada, mas não foi possível enviar a confirmação. Use Reenviar confirmação para tentar novamente.')
    } catch (error) {
      console.error(error)
      setNotice(friendlyError(error, 'Não foi possível criar a conta. Verifique os dados e tente novamente.'))
    } finally { setBusy(false) }
  }

  async function login() {
    if (!email.trim() || !password) return setNotice('Informe seu e-mail e sua senha.')
    setBusy(true)
    try {
      const credential = await signInWithEmailAndPassword(auth, email.trim().toLowerCase(), password)
      await credential.user.reload()
      await credential.user.getIdToken(true)
      setFirebaseUser({ ...credential.user, uid: credential.user.uid, email: credential.user.email, emailVerified: credential.user.emailVerified, isAnonymous: credential.user.isAnonymous })
      setModal(credential.user.uid !== ADMIN_UID && !credential.user.emailVerified ? 'verifyEmail' : '')
      setEmail(''); setPassword('')
      setNotice(credential.user.uid !== ADMIN_UID && !credential.user.emailVerified
        ? 'Confirme seu e-mail para publicar anúncios. Caso não encontre a mensagem, solicite um novo link.'
        : 'Login realizado com sucesso!')
    } catch (error) {
      console.error(error)
      setNotice('Não foi possível entrar. Confira o e-mail e a senha e tente novamente.')
    } finally { setBusy(false) }
  }

  async function logout() {
    try { await signOut(auth); setNotice('Você saiu da sua conta.') }
    catch (error) { console.error(error); setNotice(friendlyError(error, 'Não foi possível sair da conta. Tente novamente.')) }
  }

  function openPublish() {
    if (!user) {
      setModal('auth')
      return
    }
    if (needsEmailVerification) {
      setModal('verifyEmail')
      return
    }
    setEditingListing(null)
    setTitle('')
    setDescription('')
    setPrice('')
    setVehicleType('electric')
    setManufactureYear('')
    setModelYear('')
    setPhotos([])
    setPhotoPreviews([])
    setUf('')
    setCity('')
    setModal('publish')
  }

  async function publish() {
    if (!user || !firebaseUser || firebaseUser.isAnonymous) return setNotice('Entre ou crie uma conta com e-mail e senha para publicar anúncios.')
    if (needsEmailVerification) { setModal('verifyEmail'); return setNotice('Confirme seu e-mail antes de publicar anúncios.') }
    if (!firebaseReady) return setNotice('O serviço de publicação está indisponível. Tente novamente mais tarde.')
    if (!title.trim() || !description.trim()) return setNotice('Preencha o título e a descrição.')
    if (!manufactureYear || !modelYear) return setNotice('Selecione o ano de fabricação e o ano do modelo.')
    const numericPrice = Number(String(price).replace(/\D/g, ''))
    if (!price.trim() || !Number.isFinite(numericPrice) || numericPrice <= 0) return setNotice('Informe um valor válido para o veículo.')
    if (!uf || !city) return setNotice('Informe o estado e a cidade do veículo.')
    if (!statesList.some(item => item.sigla === uf)) return setNotice('Informe uma UF válida, como MG ou SP.')
    if (!citiesList.some(item => item.nome.toLocaleLowerCase('pt-BR') === city.trim().toLocaleLowerCase('pt-BR'))) return setNotice('Selecione uma cidade válida da lista de municípios.')
    if (photos.length > MAX_LISTING_PHOTOS) return setNotice(`Você pode enviar no máximo ${MAX_LISTING_PHOTOS} fotos.`)
    if (description.trim().length > 5000) return setNotice('A descrição deve ter no máximo 5.000 caracteres.')
    setBusy(true)
    try {
      const currentFirebaseUser = auth.currentUser
      if (!currentFirebaseUser || currentFirebaseUser.isAnonymous || currentFirebaseUser.uid !== user.uid) throw new Error('Entre com e-mail e senha para publicar.')
      await currentFirebaseUser.reload()
      await currentFirebaseUser.getIdToken(true)
      if (currentFirebaseUser.uid !== ADMIN_UID && !currentFirebaseUser.emailVerified) throw new Error('Confirme seu e-mail antes de publicar.')
      const photoUrls = await prepareListingPhotos(photos)

      const listingRef = await addDoc(collection(db, 'listings'), {
        title: title.trim(),
        titleWords: titleSearchIndex(title),
        description: description.trim(),
        price: numericPrice,
        city,
        state: uf,
        photoUrls,
        vehicleType,
        manufactureYear: Number(manufactureYear),
        modelYear: Number(modelYear),
        ownerUid: currentFirebaseUser.uid,
        createdAt: serverTimestamp()
      })
      // O e-mail do anunciante fica em subcoleção privada, nunca no anúncio público.
      await setDoc(doc(db, 'listings', listingRef.id, 'private', 'contact'), {
        ownerEmail: user.email.trim().toLowerCase()
      })
      invalidateStartupPreview(HOME_PREVIEW_KEY)
      // Atualização imediata da vitrine, sem depender de F5 no celular.
      // A consulta seguinte confirma a ordenação, os filtros e a contagem no servidor.
      const publishedItem = {
        id: listingRef.id, title: title.trim(), titleWords: titleSearchIndex(title),
        description: description.trim(), price: numericPrice, city, state: uf,
        photoUrls, vehicleType, manufactureYear: Number(manufactureYear), modelYear: Number(modelYear), ownerUid: currentFirebaseUser.uid,
        createdAt: Timestamp.now()
      }
      setListings(current => [publishedItem, ...current.filter(item => item.id !== listingRef.id)])
      setPage(1)
      setResultsRevision(current => current + 1)
      const matchesCity = !filterCity || filterCity === `${uf}|${city}`
      const tokens = titleTokens(querySearch)
      const matchesSearch = !tokens.length || matchesTitle(publishedItem, tokens)
      if (matchesCity && matchesSearch) {
        setShown(current => [publishedItem, ...current.filter(item => item.id !== listingRef.id)].slice(0, PAGE_SIZE))
        setResultTotal(current => current === null ? null : current + 1)
      }
      setTitle(''); setDescription(''); setPrice(''); setVehicleType('electric'); setManufactureYear(''); setModelYear(''); setPhotos([]); setPhotoPreviews([]); setUf(''); setCity(''); setModal('')
      await loadListings()
      setNotice('Anúncio publicado com sucesso!')
    } catch (error) {
      console.error(error)
      setNotice(friendlyError(error, 'Não foi possível publicar o anúncio. Confira os dados e tente novamente.'))
    } finally { setBusy(false) }
  }


  function openEditListing(item) {
    if (item.demo || item.ownerUid !== firebaseUser?.uid) return
    setEditingListing(item)
    setTitle(item.title || '')
    setDescription(item.description || '')
    setPrice(formatStoredPrice(item.price))
    setVehicleType(item.vehicleType === 'hybrid' ? 'hybrid' : 'electric')
    setManufactureYear(item.manufactureYear != null ? String(item.manufactureYear) : '')
    setModelYear(item.modelYear != null ? String(item.modelYear) : '')
    setUf(item.state || '')
    setCity(item.city || '')
    const existingPhotos = Array.isArray(item.photoUrls) ? item.photoUrls.slice(0, MAX_LISTING_PHOTOS) : []
    setPhotos(existingPhotos)
    setPhotoPreviews(existingPhotos)
    setSelected(null)
    setModal('edit')
  }

  async function saveListingChanges() {
    if (needsEmailVerification) { setModal('verifyEmail'); return setNotice('Confirme seu e-mail antes de editar anúncios.') }
    if (!editingListing || editingListing.ownerUid !== firebaseUser?.uid) return setNotice('Você não tem permissão para editar este anúncio.')
    if (!title.trim() || !description.trim()) return setNotice('Preencha o título e a descrição.')
    if (!manufactureYear || !modelYear) return setNotice('Selecione o ano de fabricação e o ano do modelo.')
    if (!uf || !city) return setNotice('Informe o estado e a cidade do veículo.')
    if (!statesList.some(item => item.sigla === uf)) return setNotice('Informe uma UF válida, como MG ou SP.')
    if (!citiesList.some(item => item.nome.toLocaleLowerCase('pt-BR') === city.trim().toLocaleLowerCase('pt-BR'))) return setNotice('Selecione uma cidade válida da lista de municípios.')
    const numericPrice = Number(String(price).replace(/\D/g, ''))
    if (!price.trim() || !Number.isFinite(numericPrice) || numericPrice <= 0) return setNotice('Informe um valor válido para o veículo.')
    if (description.trim().length > 5000) return setNotice('A descrição deve ter no máximo 5.000 caracteres.')
    setBusy(true)
    try {
      await auth.currentUser.reload()
      await auth.currentUser.getIdToken(true)
      if (auth.currentUser.uid !== ADMIN_UID && !auth.currentUser.emailVerified) throw new Error('Confirme seu e-mail antes de editar anúncios.')
      const photoUrls = await prepareListingPhotos(photos)
      const updatedFields = {
        title: title.trim(),
        titleWords: titleSearchIndex(title),
        description: description.trim(),
        price: numericPrice,
        city,
        state: uf,
        photoUrls,
        vehicleType,
        manufactureYear: Number(manufactureYear),
        modelYear: Number(modelYear)
      }
      await updateDoc(doc(db, 'listings', editingListing.id), updatedFields)
      await setDoc(doc(db, 'listings', editingListing.id, 'private', 'contact'), {
        ownerEmail: user.email.trim().toLowerCase()
      }, { merge: true })
      // Atualiza o card local imediatamente e consulta novamente a vitrine.
      // A nova consulta também aplica eventuais mudanças nos filtros da busca.
      setListings(current => current.map(item => item.id === editingListing.id ? { ...item, ...updatedFields } : item))
      invalidateStartupPreview(HOME_PREVIEW_KEY)
      setShown(current => current.map(item => item.id === editingListing.id ? { ...item, ...updatedFields } : item))
      setResultsRevision(current => current + 1)
      setEditingListing(null)
      setTitle(''); setDescription(''); setPrice(''); setVehicleType('electric'); setManufactureYear(''); setModelYear(''); setPhotos([]); setPhotoPreviews([]); setUf(''); setCity('')
      setModal('myListings')
      await loadListings()
      setNotice('Anúncio atualizado com sucesso!')
    } catch (error) {
      console.error(error)
      setNotice(friendlyError(error, 'Não foi possível atualizar o anúncio. Confira os dados e tente novamente.'))
    } finally { setBusy(false) }
  }

  function addPhotoAt(index, file) {
    if (!file) return
    const nextPhotos = [...photos]
    const nextPreviews = [...photoPreviews]
    nextPhotos[index] = file
    setPhotos(nextPhotos)
    readFilePreview(file).then(preview => {
      nextPreviews[index] = preview
      setPhotoPreviews([...nextPreviews])
    }).catch(() => setNotice(`Não foi possível visualizar a foto ${index + 1}.`))
  }

  function removePhotoAt(index) {
    const nextPhotos = [...photos]
    const nextPreviews = [...photoPreviews]
    nextPhotos[index] = null
    nextPreviews[index] = null
    setPhotos(nextPhotos)
    setPhotoPreviews(nextPreviews)
  }


  async function sendProposal() {
    if (!proposal.trim() || !proposalEmail.trim()) return setNotice('Informe seu e-mail e escreva uma mensagem.')
    if (!/^\S+@\S+\.\S+$/.test(proposalEmail.trim())) return setNotice('Informe um e-mail válido.')
    if (proposal.trim().length < 5 || proposal.trim().length > 5000) return setNotice('A mensagem deve ter entre 5 e 5.000 caracteres.')
    if (selected?.demo) return setNotice('Este é um anúncio de demonstração. Escolha um anúncio publicado para enviar uma mensagem.')
    if (!firebaseReady) return setNotice('Não foi possível conectar ao serviço de mensagens.')
    setBusy(true)
    try {
      await addDoc(collection(db, 'proposals'), {
        listingId: selected.id,
        senderEmail: proposalEmail.trim().toLowerCase(),
        message: proposal.trim(),
        status: 'pending',
        createdAt: serverTimestamp()
      })
      setProposal(''); setProposalEmail('')
      setNotice('Mensagem registrada! O sistema enviará seu e-mail ao anunciante em alguns minutos.')
    } catch (error) {
      console.error(error)
      setNotice(friendlyError(error, 'Não foi possível enviar a mensagem. Tente novamente.'))
    } finally { setBusy(false) }
  }

  async function removeListing(item) {
    if (busy || item.demo || (item.ownerUid !== firebaseUser?.uid && !isAdmin)) return
    if (!confirm('Excluir este anúncio?')) return
    setBusy(true)
    try {
      await deleteDoc(doc(db, 'listings', item.id, 'private', 'contact')).catch(() => {})
      await deleteDoc(doc(db, 'listings', item.id))
      invalidateStartupPreview(HOME_PREVIEW_KEY)
      // Só retira da interface depois que o Firestore confirmar a exclusão.
      setListings(current => current.filter(listing => listing.id !== item.id))
      setShown(current => current.filter(listing => listing.id !== item.id))
      if (shown.some(listing => listing.id === item.id)) {
        setResultTotal(current => current === null ? null : Math.max(0, current - 1))
      }
      setSelected(current => current?.id === item.id ? null : current)
      setPage(1)
      // Refaz busca, total e cursores de paginação sem exigir F5.
      setResultsRevision(current => current + 1)
      setNotice('Anúncio excluído com sucesso!')
      await loadListings()
    } catch (error) {
      console.error(error)
      setNotice(friendlyError(error, 'Não foi possível excluir o anúncio. Tente novamente.'))
    } finally {
      setBusy(false)
    }
  }

  return <div className="site-shell">
    <div className="sticky-top-stack">
    <header className="header">
      <a className="brand" href="#" onClick={() => { setSelected(null); setModal('') }}>
        <span className="brand-mark"><CarFront size={25}/><Zap size={12}/></span>
        <span>SÓ<span className="brand-green">ELÉTRICOS</span><small>CLASSIFICADOS DE VEÍCULOS ELÉTRICOS</small></span>
      </a>
      <div className="header-visitor-city"><MapPin size={15}/><span>{visitorPlace ? `${visitorPlace.city} - ${visitorPlace.state}` : 'Sua cidade'}</span><button type="button" onClick={openCityDialog}>Alterar</button></div>
      <div style={{ display: 'flex', alignItems: 'center', alignSelf: 'stretch', flex: '1 1 auto', minWidth: 0, gap: 12 }}>
        <nav style={{ minWidth: 0, marginLeft: 'auto', overflowX: 'auto' }}>
          <button className="nav-link" onClick={openPublish}><Plus size={16}/> {user ? 'Anunciar' : 'Anunciar/Entrar'}</button>
          {isAdmin && <button className="nav-link" onClick={() => { setSelected(null); setModal('adminListings'); loadListings() }}>Administrar anúncios</button>}
          {isAdmin && <button className="nav-link" onClick={() => { setSelected(null); resetCampaignForm(); setModal('campaigns') }}>Publicidade</button>}
          {isAdmin && <button className="nav-link" onClick={() => { setSelected(null); resetPromoForm(); setModal('promoVideos') }}>Vídeo promocional</button>}
          {user && <button className="nav-link" onClick={() => { setSelected(null); setModal('myListings'); loadListings() }}>Meus Anúncios</button>}
          {needsEmailVerification && <button className="nav-link" onClick={() => setModal('verifyEmail')}>Confirmar e-mail</button>}
          {user && <button className="nav-link" onClick={() => setModal('password')}>Alterar senha</button>}
          {isAdmin && <button className="nav-link" onClick={() => { setModal('stats'); loadStats() }}>Estatísticas</button>}
        </nav>
        {user && <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'flex-end', flexShrink: 0, gap: 3, minWidth: 56, maxWidth: 'min(220px, 40%)' }}>
          {user.email && <span style={{ maxWidth: '100%', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', color: '#c2d6cb', fontSize: 11, lineHeight: 1.2 }} title={user.email}>{user.email}</span>}
          <button className="nav-link muted" style={{ whiteSpace: 'nowrap' }} onClick={logout}><LogOut size={16}/> Sair</button>
        </div>}
      </div>
    </header>
    </div>
    {cityDialogOpen && <div className="city-confirm-overlay" onMouseDown={e => { if (e.target === e.currentTarget) closeCityDialog() }}>
      <section className="city-confirm-modal" role="dialog" aria-modal="true" aria-labelledby="city-confirm-title">
        <button type="button" className="city-confirm-close" aria-label="Fechar sem escolher cidade" onClick={closeCityDialog}><X size={20}/></button>
        <label id="city-confirm-title" htmlFor="visitor-city-input">Sua cidade:</label>
        <div className="city-confirm-input-wrap">
          <input id="visitor-city-input" autoComplete="off" value={cityChoiceText}
            placeholder={cityChoiceLoading ? 'Carregando cidades...' : 'Digite e selecione sua cidade'}
            onFocus={() => { cityChoiceTouchedRef.current = true; setCityChoiceText(''); setCityChoiceSelected(null); setCityChoiceError(''); setCityChoiceMenuOpen(false) }}
            onChange={e => { cityChoiceTouchedRef.current = true; setCityChoiceText(e.target.value); setCityChoiceSelected(null); setCityChoiceError(''); setCityChoiceMenuOpen(true) }}
            onKeyDown={e => { if (e.key === 'Enter') { e.preventDefault(); if (cityChoiceMatches.length === 1) { const item = cityChoiceMatches[0]; setCityChoiceText(`${item.city} - ${item.state}`); setCityChoiceSelected(item); setCityChoiceMenuOpen(false) } else confirmCityChoice() } if (e.key === 'Escape') setCityChoiceMenuOpen(false) }}/>
          {cityChoiceMenuOpen && cityChoiceMatches.length > 0 && <div className="city-confirm-suggestions" role="listbox">
            {cityChoiceMatches.map(item => <button type="button" role="option" key={`${item.state}-${item.city}`}
              onClick={() => { setCityChoiceText(`${item.city} - ${item.state}`); setCityChoiceSelected(item); setCityChoiceError(''); setCityChoiceMenuOpen(false) }}>
              {item.city} - {item.state}
            </button>)}
          </div>}
        </div>
        {cityChoiceError && <p className="city-confirm-error" role="alert">{cityChoiceError}</p>}
        <button type="button" className="city-confirm-submit" onClick={confirmCityChoice}>Confirmar</button>
      </section>
    </div>}
    {activePromoVideo && <PromotionalVideo key={activePromoVideo.id} campaign={activePromoVideo} onClose={dismissPromoVideo}/>}
    <div className="sticky-horizontal-ad">
      <CampaignSlot campaigns={localCampaigns} position="horizontal" onHorizontalSettled={setHorizontalSettledKey}/>
    </div>

    <main>
      <section className="search-panel"><div className="search-input-wrap"><Search size={21}/><input value={search} onChange={e => doSearch(e.target.value)} onKeyDown={e => { if (e.key === 'Enter') applySearch(search) }} placeholder="Busque pelo início das palavras do título (ex.: geel ex, byd ki)..." /></div><button className="search-button" onClick={() => applySearch(search)}>Buscar</button></section>
      <div className="content-layout">
        <CampaignSlot campaigns={secondaryContentReady ? localCampaigns : NO_CAMPAIGNS} position="left"/>
        <section className="results">
          <div className="section-heading"><div><div style={{display:'flex',alignItems:'center',gap:10,flexWrap:'wrap',marginBottom:8}}><label htmlFor="city-filter" style={{fontSize:13,fontWeight:700}}>Filtre também por cidade</label><div style={{position:'relative',minWidth:210,maxWidth:300}}><input id="city-filter" value={filterCityInput} placeholder="Todas as cidades" autoComplete="off" onFocus={() => setFilterCitiesOpen(true)} onChange={e => { setFilterCityInput(e.target.value); setFilterCitiesOpen(true); if (!e.target.value) {setFilterCity('');setPage(1)} }} style={{width:'100%',padding:'9px 12px',borderRadius:8,border:'1px solid #bbb'}}/>{filterCityInput && <button type="button" onClick={() => {setFilterCityInput('');setFilterCity('');setPage(1);setFilterCitiesOpen(false)}} aria-label="Limpar cidade" style={{position:'absolute',right:3,top:5,background:'transparent',border:0,cursor:'pointer'}}><X size={16}/></button>}{filterCitiesOpen && filterCityInput.trim() && <div style={{position:'absolute',top:'100%',left:0,right:0,zIndex:20,maxHeight:210,overflowY:'auto',background:'white',border:'1px solid #ccc',borderRadius:6,boxShadow:'0 4px 12px #0002'}}>{filterCities.filter(c => normalizePlace(`${c.city} ${c.state}`).includes(normalizePlace(filterCityInput))).slice(0,25).map(c => <button type="button" key={`${c.state}-${c.city}`} style={{display:'block',width:'100%',textAlign:'left',padding:9,background:'white',border:0,cursor:'pointer'}} onClick={() => {setFilterCity(`${c.state}|${c.city}`);setFilterCityInput(`${c.city} - ${c.state}`);setFilterCitiesOpen(false);setPage(1)}}>{c.city} - {c.state}</button>)}</div>}</div></div><h2>Carros elétricos à venda</h2></div>{resultTotal !== null && <span className="result-count">{resultTotal} {resultTotal === 1 ? 'anúncio' : 'anúncios'}</span>}</div>
          {!secondaryContentReady || (loadingResults && (shownView !== resultView || !shown.length)) ? <div className="empty"><p>Buscando anúncios...</p></div> : shown.length ? <div className="ad-grid">{shown.map((item, index) => <AdCard key={item.id} item={item} eager={index < FIRST_ROW_SIZE} onOpen={openListing}/>)}</div> : <div className="empty"><CarFront size={36}/><h3>Nenhum anúncio encontrado</h3><p>Tente buscar por outra marca ou modelo.</p></div>}
          {pages > 1 && <div className="pagination"><button disabled={page === 1} onClick={() => setPage(p => p - 1)}><ChevronLeft size={18}/> Anterior</button><span>Página {page} de {pages}</span><button disabled={page === pages} onClick={() => setPage(p => p + 1)}>Próxima <ChevronRight size={18}/></button></div>}
        </section>
        <CampaignSlot campaigns={secondaryContentReady ? localCampaigns : NO_CAMPAIGNS} position="right"/>
      </div>
    </main>

    <footer><div className="footer-brand">SÓ<span>ELÉTRICOS</span></div><p>Classificados de veículos elétricos. Negocie diretamente com o anunciante.</p><small>© {new Date().getFullYear()} Só Elétricos. Todos os direitos reservados.</small></footer>

    {selected && <div className="overlay" onClick={() => { setSelected(null); setSelectedPhotoIndex(0); const u = new URL(window.location.href); if (u.searchParams.has('anuncio')) { u.searchParams.delete('anuncio'); window.history.replaceState(null, '', u.pathname + u.search + u.hash) } }}><section className="detail-modal" onClick={e => e.stopPropagation()}>
      <button className="close" onClick={() => { setSelected(null); setSelectedPhotoIndex(0); const u = new URL(window.location.href); if (u.searchParams.has('anuncio')) { u.searchParams.delete('anuncio'); window.history.replaceState(null, '', u.pathname + u.search + u.hash) } }}><X/></button>
      <div className="detail-photos">{(() => { const gallery = selected.photoUrls?.length ? selected.photoUrls : ['https://placehold.co/900x600/eaf1ed/426354?text=Sem+foto']; const active = Math.min(selectedPhotoIndex, gallery.length - 1); return <><img className="detail-main-photo" src={gallery[active]} alt={`${selected.title} foto principal`} onClick={() => setSelectedPhotoIndex((active + 1) % gallery.length)}/><div className="detail-thumbnails">{gallery.map((src, i) => <button type="button" key={i} className={i === active ? 'active' : ''} onClick={() => setSelectedPhotoIndex(i)} aria-label={`Visualizar foto ${i + 1}`}><img src={src} alt={`${selected.title} miniatura ${i + 1}`}/></button>)}</div></> })()}</div>
      <div className="detail-content"><button className="back-link" onClick={() => { setSelected(null); setSelectedPhotoIndex(0); const u = new URL(window.location.href); if (u.searchParams.has('anuncio')) { u.searchParams.delete('anuncio'); window.history.replaceState(null, '', u.pathname + u.search + u.hash) } }}><ArrowLeft size={15}/> Voltar aos anúncios</button><span className="eyebrow dark">VEÍCULO ELÉTRICO</span><div className="detail-title-row"><h2>{selected.title}</h2>{listingYears(selected) && <span className="detail-year-info">{listingYears(selected)}</span>}</div><div className="detail-price-row">{selected.price > 0 && <div className="detail-price">{formatCurrency(selected.price)}</div>}{selected.city && <p className="location"><MapPin size={14}/> {selected.city}{selected.state ? ` - ${selected.state}` : ''}</p>}</div><p className="description">{selected.description}</p>
        {(firebaseUser?.uid === selected.ownerUid || isAdmin) && <div className="owner-actions">{firebaseUser?.uid === selected.ownerUid && <button className="edit-button" onClick={() => openEditListing(selected)}><Pencil size={15}/> Editar anúncio</button>}<button className="delete-button" onClick={() => removeListing(selected)}><Trash2 size={16}/> Excluir anúncio</button></div>}
        <div className="proposal-box"><h3>Gostou deste veículo?</h3><p>Envie uma mensagem diretamente ao anunciante. Ela será encaminhada por e-mail.</p><input type="email" value={proposalEmail} onChange={e => setProposalEmail(e.target.value)} placeholder="Seu e-mail de contato"/><textarea value={proposal} onChange={e => setProposal(e.target.value)} placeholder="Escreva sua mensagem ou proposta..." rows="4"/><button className="primary full" disabled={busy} onClick={sendProposal}><Mail size={17}/> {busy ? 'Enviando...' : 'Enviar mensagem ao anunciante'}</button></div>
      </div>
    </section></div>}

    {modal && <div className="overlay" onClick={() => setModal('')}><section className="form-modal" onClick={e => e.stopPropagation()}><button className="close" onClick={() => setModal('')}><X/></button>
      {modal === 'campaigns' && isAdmin && campaignAdminStatus !== 'ready' &&
        <p>{campaignAdminStatus === 'error' ? 'Não foi possível carregar as campanhas.' : 'Carregando campanhas…'}</p>}
      {modal === 'campaigns' && isAdmin && campaignAdminStatus === 'ready' && <><span className="eyebrow dark">ADMINISTRAÇÃO</span><h2>Gerenciar publicidade local</h2><p className="form-help">Cadastre imagens ou GIFs hospedados em um endereço HTTPS público. A cidade da publicidade é escolhida pelo visitante; se ele não escolher, usamos a localização aproximada pelo IP. A imagem deve estar publicada, por exemplo, na pasta public/banners do GitHub Pages.</p>
        <label>Anunciante</label><input value={campaignName} onChange={e => setCampaignName(e.target.value)} placeholder="Nome da empresa" maxLength={120}/>
        <CampaignLocationFields state={campaignState} setState={setCampaignState} city={campaignCity} setCity={setCampaignCity} />
        <label>Espaço publicitário</label><select value={campaignPosition} onChange={e => setCampaignPosition(e.target.value)}><option value="horizontal">Horizontal superior</option><option value="left">Lateral esquerda</option><option value="right">Lateral direita</option></select>
        <label>Imagem ou GIF para computador (HTTPS)</label><input value={campaignImage} onChange={e => setCampaignImage(e.target.value)} placeholder="https://.../banners/empresa-pc.jpg"/>
        <label>Imagem ou GIF para celular (HTTPS, opcional)</label><input value={campaignMobileImage} onChange={e => setCampaignMobileImage(e.target.value)} placeholder="https://.../banners/empresa-celular.jpg"/>
        <label>Link HTTPS de destino</label><input value={campaignUrl} onChange={e => setCampaignUrl(e.target.value)} placeholder="https://www.anunciante.com.br"/>
        <div className="two-fields"><div><label>Início (opcional)</label><input type="date" value={campaignStart} onChange={e => setCampaignStart(e.target.value)}/></div><div><label>Fim (opcional)</label><input type="date" value={campaignEnd} onChange={e => setCampaignEnd(e.target.value)}/></div></div>
        <button className="primary full" disabled={busy} onClick={saveCampaign}>{busy ? 'Salvando...' : editingCampaignId ? 'Salvar alterações da publicidade' : 'Cadastrar publicidade'}</button>{editingCampaignId && <button type="button" className="secondary full" disabled={busy} onClick={resetCampaignForm}>Cancelar edição</button>}
        <h3>Campanhas cadastradas</h3><div className="my-listings">{campaigns.map(c => <div className="my-listing-row" key={c.id}><div className="my-listing-info"><strong>{c.name}</strong><small>{c.state === 'BR' && normalizePlace(c.city) === 'todas' ? 'Todas as cidades - Todos os estados' : `${c.city} - ${c.state}`} · {c.position} · {c.active ? 'Ativa' : 'Pausada'}</small></div><button type="button" className="edit-button" disabled={busy} onClick={() => editCampaign(c)}><Pencil size={14}/> Editar</button><button type="button" className="edit-button" disabled={busy} onClick={() => changeCampaign(c, !c.active)}>{c.active ? 'Pausar' : 'Ativar'}</button><button type="button" className="delete-button" disabled={busy} onClick={() => changeCampaign(c, null)}>Excluir</button></div>)}</div>
      </>}
      {modal === 'promoVideos' && isAdmin && <>
        <span className="eyebrow dark">ADMINISTRAÇÃO</span><h2>Vídeo promocional flutuante</h2>
        <p className="form-help">O vídeo aparece uma vez por aba/visita, em tamanho reduzido no celular. Campanhas locais têm prioridade; sem campanha local, aparece a nacional. O navegador pode bloquear a reprodução automática com som — nesse caso o visitante verá o botão de ativação.</p>
        <label>Nome da campanha</label><input value={promoName} maxLength={120} onChange={e => setPromoName(e.target.value)} placeholder="Ex.: Apresentação Só Elétricos"/>
        <CampaignLocationFields state={promoState} setState={setPromoState} city={promoCity} setCity={setPromoCity}/>
        <label>Link HTTPS direto do vídeo MP4</label><input type="url" value={promoUrl} onChange={e => setPromoUrl(e.target.value)} placeholder="https://www.soeletricosbrasil.com.br/videos/promocional.mp4"/>
        <p className="form-help">Hospede um vídeo MP4 comprimido na pasta public/videos do site. No cadastro, informe o endereço do vídeo.</p>
        <div className="two-fields"><div><label>Início (opcional)</label><input type="date" value={promoStart} onChange={e => setPromoStart(e.target.value)}/></div><div><label>Fim (opcional)</label><input type="date" value={promoEnd} onChange={e => setPromoEnd(e.target.value)}/></div></div>
        <button className="primary full" disabled={busy} onClick={savePromoVideo}>{busy ? 'Salvando...' : editingPromoId ? 'Salvar alterações do vídeo' : 'Cadastrar vídeo promocional'}</button>
        {editingPromoId && <button type="button" className="secondary full" disabled={busy} onClick={resetPromoForm}>Cancelar edição</button>}
        <h3>Vídeos cadastrados</h3><div className="my-listings">{promoVideos.map(c => <div className="my-listing-row" key={c.id}><div className="my-listing-info"><strong>{c.name}</strong><small>{c.state === 'BR' && normalizePlace(c.city) === 'todas' ? 'Todo o Brasil' : `${c.city} - ${c.state}`} · {c.active ? 'Ativo' : 'Pausado'}</small></div><button type="button" className="edit-button" disabled={busy} onClick={() => editPromoVideo(c)}><Pencil size={14}/> Editar</button><button type="button" className="edit-button" disabled={busy} onClick={() => changePromoVideo(c, !c.active)}>{c.active ? 'Pausar' : 'Ativar'}</button><button type="button" className="delete-button" disabled={busy} onClick={() => changePromoVideo(c, null)}>Excluir</button></div>)}</div>
      </>}
      {modal === 'adminListings' && isAdmin && <><span className="eyebrow dark">ADMINISTRAÇÃO</span><h2>Todos os anúncios</h2><button className="secondary full" disabled={busy} onClick={indexExistingListings}>Indexar títulos dos anúncios existentes (uma vez)</button><h3>Backup dos anúncios</h3><p className="form-help">Backup completo de anúncios e fotos, em arquivo JSON. Não inclui contas de usuários, contatos privados nem propostas. Guarde o arquivo em local seguro.</p><button className="secondary full" disabled={busy} onClick={downloadBackup}>Baixar backup completo</button><input ref={backupInput} type="file" accept=".json,application/json" style={{display:'none'}} onChange={restoreBackup}/><button className="secondary full" disabled={busy} onClick={() => backupInput.current?.click()}>Restaurar anúncios do backup</button>{backupStatus && <p className="form-help" role="status">{backupStatus}</p>}<p className="form-help">Exclua anúncios de qualquer anunciante. Esta operação é permanente.</p><div className="my-listings">{listings.map(item => <div className="my-listing-row" key={item.id}><img src={item.photoUrls?.[0] || 'https://placehold.co/120x90/eaf1ed/426354?text=Sem+foto'} alt=""/><div className="my-listing-info"><strong>{item.title}</strong><small>{item.city || ''} - {item.state || ''}</small></div><button type="button" className="delete-button" onClick={() => removeListing(item)}><Trash2 size={14}/> Excluir</button></div>)}</div></>}
      {modal === 'myListings' && <><span className="eyebrow dark">SUA GARAGEM</span><h2>Meus Anúncios</h2><p className="form-help">Gerencie seus veículos publicados. Você pode editar todas as informações e trocar as fotos.</p><div className="my-listings">{!listingsLoading && listings.filter(item => !item.demo && item.ownerUid === firebaseUser?.uid).map(item => <div className="my-listing-row" key={item.id}><img src={item.photoUrls?.[0] || 'https://placehold.co/120x90/eaf1ed/426354?text=Sem+foto'} alt=""/><div className="my-listing-info"><strong>{item.title}</strong><small>{item.price ? formatCurrency(item.price) : 'Sem valor informado'}</small>{listingYears(item) && <small>{listingYears(item)}</small>}<small>{item.city || ''}{item.state ? ` - ${item.state}` : ''}</small></div><button type="button" className="edit-button" onClick={() => openEditListing(item)}><Pencil size={14}/> Editar</button></div>)}{listingsLoading ? <div className="empty compact"><p>Carregando seus anúncios…</p></div> : !listings.some(item => !item.demo && item.ownerUid === firebaseUser?.uid) && <div className="empty compact"><CarFront size={30}/><h3>Você ainda não tem anúncios</h3><p>Seus veículos publicados aparecerão aqui.</p></div>}</div></>}
      {modal === 'stats' && isAdmin && <><span className="eyebrow dark">ADMINISTRAÇÃO</span><h2>Estatísticas de visitas</h2><p className="form-help">Total de carregamentos da página desde a ativação do contador, incluindo atualizações (F5). Não são visitantes únicos nem números auditados.</p><h3>Total acumulado: {stats.toLocaleString('pt-BR')}</h3><button className="secondary full" onClick={loadStats} disabled={statsLoading}>{statsLoading ? 'Carregando...' : 'Atualizar total'}</button></>}

      {modal === 'password' && user && <><span className="eyebrow dark">MINHA CONTA</span><h2>Alterar senha</h2><label>Senha atual</label><input type="password" value={currentPassword} onChange={e => setCurrentPassword(e.target.value)}/><label>Nova senha</label><input type="password" value={newPassword} onChange={e => setNewPassword(e.target.value)}/><button className="primary full" disabled={busy} onClick={changePassword}>Salvar nova senha</button></>}
      {modal === 'verifyEmail' && user && <>
        <span className="eyebrow dark">SEGURANÇA DA CONTA</span>
        <h2>Confirme seu e-mail</h2>
        <p className="form-help">Para anunciar no Só Elétricos, confirme que você tem acesso ao endereço <strong>{user.email}</strong>. Abra o link enviado para seu e-mail e depois volte aqui.</p>
        <p className="form-help">Verifique também a pasta de spam ou lixo eletrônico. Os anúncios existentes não serão apagados.</p>
        <button className="primary full" disabled={verificationSending} onClick={checkEmailVerification}>{verificationSending ? 'Verificando...' : 'Já confirmei meu e-mail'}</button>
        <button className="secondary full" disabled={verificationSending} onClick={resendVerification}>{verificationSending ? 'Aguarde...' : 'Reenviar e-mail de confirmação'}</button>
        <button className="secondary full" onClick={logout}>Sair da conta</button>
      </>}
      {modal === 'auth' && <><span className="eyebrow dark">BEM-VINDO AO SÓ ELÉTRICOS</span><h2>Entre ou crie sua conta</h2><p className="form-help">Sua conta é protegida e pode ser acessada em diferentes dispositivos usando o mesmo e-mail e senha.</p><label>E-mail</label><input type="email" value={email} onChange={e => setEmail(e.target.value)} placeholder="voce@email.com"/><label>Senha</label><input type="password" value={password} onChange={e => setPassword(e.target.value)} placeholder="Mínimo de 6 caracteres"/><button className="primary full" disabled={busy} onClick={login}>Entrar</button><button className="secondary full" disabled={busy} onClick={register}>Criar conta</button><button className="secondary full" onClick={recoverPassword}>Esqueci minha senha</button></>}
      {modal === 'publish' && <><span className="eyebrow dark">ANUNCIE GRÁTIS</span><h2>Cadastre seu veículo</h2><p className="form-help">Até {MAX_LISTING_PHOTOS} fotos, comprimidas automaticamente para economizar espaço. O limite total das imagens é de 700 KB por anúncio.</p><label>Fotos (até {MAX_LISTING_PHOTOS}, anexadas individualmente)</label><div className="photo-slots">{PHOTO_SLOTS.map(index => <div className="photo-slot" key={index}><label className="upload-area"><ImagePlus size={17}/><span>{photoPreviews[index] ? `Trocar foto ${index + 1}` : `Anexar foto ${index + 1}`}</span><input type="file" accept="image/*" onChange={e => { addPhotoAt(index, e.target.files?.[0]); e.target.value = '' }}/></label>{photoPreviews[index] && <div className="photo-preview"><img src={photoPreviews[index]} alt={`Prévia da foto ${index + 1}`}/><button type="button" onClick={() => removePhotoAt(index)} aria-label={`Remover foto ${index + 1}`}><X size={14}/></button></div>}</div>)}</div><small className="file-list">{photos.filter(Boolean).length} de {MAX_LISTING_PHOTOS} fotos selecionadas</small><ListingLocationFields uf={uf} setUf={setUf} city={city} setCity={setCity} statesList={statesList} citiesList={citiesList} citiesLoading={citiesLoading} /><label>Tipo de veículo</label><div className="two-fields" style={{marginBottom: 12}}><label style={{display: 'flex', alignItems: 'center', gap: 8, cursor: 'pointer'}}><input type="radio" name="vehicleType" value="electric" checked={vehicleType === 'electric'} onChange={() => setVehicleType('electric')} style={{width: 'auto'}}/> Elétrico</label><label style={{display: 'flex', alignItems: 'center', gap: 8, cursor: 'pointer'}}><input type="radio" name="vehicleType" value="hybrid" checked={vehicleType === 'hybrid'} onChange={() => setVehicleType('hybrid')} style={{width: 'auto'}}/> Híbrido</label></div><YearFields manufactureYear={manufactureYear} setManufactureYear={setManufactureYear} modelYear={modelYear} setModelYear={setModelYear}/><label>Título do anúncio</label><input value={title} onChange={e => setTitle(e.target.value)} placeholder="Ex.: BYD Dolphin Plus 2025"/><label>Valor do veículo (R$)</label><input inputMode="numeric" type="text" autoComplete="off" value={price} onChange={e => setPrice(formatPriceEditing(e.target.value))} placeholder="Ex.: 129.900"/><label>Descrição</label><textarea value={description} onChange={e => setDescription(e.target.value)} rows="5" placeholder="Descreva o veículo, ano, quilometragem, autonomia, estado de conservação..."/><button className="primary full" disabled={busy} onClick={publish}>{busy ? 'Salvando...' : 'Publicar anúncio'}</button></>}
      {modal === 'edit' && <><span className="eyebrow dark">ATUALIZE SEU ANÚNCIO</span><h2>Editar veículo</h2><p className="form-help">Altere os dados e substitua ou remova as fotos. As mudanças serão aplicadas ao anúncio publicado.</p><label>Fotos (até {MAX_LISTING_PHOTOS}, anexadas individualmente)</label><div className="photo-slots">{PHOTO_SLOTS.map(index => <div className="photo-slot" key={index}><label className="upload-area"><ImagePlus size={17}/><span>{photoPreviews[index] ? `Trocar foto ${index + 1}` : `Anexar foto ${index + 1}`}</span><input type="file" accept="image/*" onChange={e => { addPhotoAt(index, e.target.files?.[0]); e.target.value = '' }}/></label>{photoPreviews[index] && <div className="photo-preview"><img src={photoPreviews[index]} alt={`Prévia da foto ${index + 1}`}/><button type="button" onClick={() => removePhotoAt(index)} aria-label={`Remover foto ${index + 1}`}><X size={14}/></button></div>}</div>)}</div><small className="file-list">{photos.filter(Boolean).length} de {MAX_LISTING_PHOTOS} fotos selecionadas</small><ListingLocationFields uf={uf} setUf={setUf} city={city} setCity={setCity} statesList={statesList} citiesList={citiesList} citiesLoading={citiesLoading} /><label>Tipo de veículo</label><div className="two-fields" style={{marginBottom: 12}}><label style={{display: 'flex', alignItems: 'center', gap: 8, cursor: 'pointer'}}><input type="radio" name="vehicleType" value="electric" checked={vehicleType === 'electric'} onChange={() => setVehicleType('electric')} style={{width: 'auto'}}/> Elétrico</label><label style={{display: 'flex', alignItems: 'center', gap: 8, cursor: 'pointer'}}><input type="radio" name="vehicleType" value="hybrid" checked={vehicleType === 'hybrid'} onChange={() => setVehicleType('hybrid')} style={{width: 'auto'}}/> Híbrido</label></div><YearFields manufactureYear={manufactureYear} setManufactureYear={setManufactureYear} modelYear={modelYear} setModelYear={setModelYear}/><label>Título do anúncio</label><input value={title} onChange={e => setTitle(e.target.value)} placeholder="Ex.: BYD Dolphin Plus 2025"/><label>Valor do veículo (R$)</label><input inputMode="numeric" type="text" autoComplete="off" value={price} onChange={e => setPrice(formatPriceEditing(e.target.value))} placeholder="Ex.: 129.900"/><label>Descrição</label><textarea value={description} onChange={e => setDescription(e.target.value)} rows="5" placeholder="Descreva o veículo, ano, quilometragem, autonomia, estado de conservação..."/><button className="primary full" disabled={busy} onClick={saveListingChanges}>{busy ? 'Salvando...' : 'Salvar alterações'}</button></>}
    </section></div>}
    {notice && <div className="toast" role="status">{notice}<button onClick={() => setNotice('')}><X size={16}/></button></div>}
  </div>
}

export default App
