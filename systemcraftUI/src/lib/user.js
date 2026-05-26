const ADJECTIVES = ['swift','bright','calm','bold','keen','stark','grey','iron','jade','nova','echo','arc','flux','veil','rift']
const ANIMALS = ['falcon','wolf','panda','crane','lynx','raven','orca','viper','gecko','bison','moth','ibis','dingo','wren','elk']

function getCookie(name) {
  const match = document.cookie.match(new RegExp('(?:^|; )' + name + '=([^;]*)'))
  return match ? decodeURIComponent(match[1]) : null
}

function setCookie(name, value, days = 365) {
  const expires = new Date(Date.now() + days * 864e5).toUTCString()
  document.cookie = name + '=' + encodeURIComponent(value) + '; expires=' + expires + '; path=/; SameSite=Lax'
}

function generateUsername() {
  const adj = ADJECTIVES[Math.floor(Math.random() * ADJECTIVES.length)]
  const animal = ANIMALS[Math.floor(Math.random() * ANIMALS.length)]
  return adj + '-' + animal
}

export function getUserTag() {
  let tag = getCookie('sc_user_tag')
  if (!tag) {
    tag = 'u_' + crypto.randomUUID().slice(0, 12)
    setCookie('sc_user_tag', tag)
  }
  return tag
}

export function getUsername() {
  let name = getCookie('sc_username')
  if (!name) {
    name = generateUsername()
    setCookie('sc_username', name)
  }
  return name
}

export function setUsername(name) {
  setCookie('sc_username', name)
}
