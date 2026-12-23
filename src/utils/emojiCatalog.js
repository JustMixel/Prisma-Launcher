// Catálogo de emojis para el selector del Newswire: sin dependencias, curado
// y con palabras clave en español para poder buscar por texto.

export const EMOJI_GROUPS = [
    {
        id: "caras",
        label: "Caras",
        emojis: [
            ["😀", "sonrisa feliz"],
            ["😄", "sonrisa feliz alegre"],
            ["😁", "sonrisa dientes"],
            ["😂", "risa lágrimas jaja"],
            ["🤣", "risa carcajada jaja"],
            ["😊", "sonrisa tierno"],
            ["🙂", "sonrisa leve"],
            ["😉", "guiño"],
            ["😍", "amor ojos"],
            ["🥰", "amor tierno"],
            ["😘", "beso"],
            ["😜", "lengua broma"],
            ["🤪", "loco"],
            ["🤔", "pensar duda"],
            ["🤨", "ceja sospecha"],
            ["😐", "neutral"],
            ["😴", "dormido sueño"],
            ["😷", "máscara enfermo"],
            ["🤒", "enfermo"],
            ["🤯", "mente explotada"],
            ["😱", "grito susto"],
            ["😭", "llanto"],
            ["😤", "enojado resoplido"],
            ["😡", "enojo furia"],
            ["🥺", "por favor ojitos"],
            ["😳", "sonrojado sorpresa"],
            ["🤡", "payaso"],
            ["💀", "calavera muerto"],
            ["👻", "fantasma"],
            ["👽", "alien"],
            ["🤖", "robot"],
            ["😎", "cool lentes"],
            ["🥳", "fiesta"],
            ["😏", "picaro"],
            ["🙃", "al revés"]
        ]
    },
    {
        id: "gestos",
        label: "Gestos y manos",
        emojis: [
            ["👍", "pulgar arriba ok"],
            ["👎", "pulgar abajo"],
            ["👏", "aplauso bravo"],
            ["🙌", "manos arriba hurra"],
            ["🙏", "por favor gracias"],
            ["🤝", "acuerdo apretón"],
            ["👀", "ojos mirando"],
            ["💪", "fuerza brazo"],
            ["✌️", "victoria paz"],
            ["🤞", "dedos cruzados suerte"],
            ["👋", "saludo mano"],
            ["🫡", "saludo militar"],
            ["🤗", "abrazo"],
            ["👊", "puño"],
            ["🖕", "dedo medio"],
            ["✍️", "escribir"],
            ["👑", "corona rey"],
            ["🎉", "fiesta confeti"],
            ["🎊", "fiesta bola"],
            ["🔥", "fuego llama"],
            ["✨", "brillos"],
            ["⭐", "estrella"],
            ["🌟", "estrella brillante"],
            ["⚡", "rayo energía"]
        ]
    },
    {
        id: "amor",
        label: "Corazones",
        emojis: [
            ["❤️", "corazón rojo amor"],
            ["🩷", "corazón rosa"],
            ["🧡", "corazón naranja"],
            ["💛", "corazón amarillo"],
            ["💚", "corazón verde"],
            ["💙", "corazón azul"],
            ["💜", "corazón violeta"],
            ["🖤", "corazón negro"],
            ["🤍", "corazón blanco"],
            ["💔", "corazón roto"],
            ["💖", "corazón brillos"],
            ["💘", "corazón flecha"],
            ["💋", "beso labios"]
        ]
    },
    {
        id: "animales",
        label: "Animales y naturaleza",
        emojis: [
            ["🐶", "perro"],
            ["🐱", "gato"],
            ["🦊", "zorro"],
            ["🐻", "oso"],
            ["🐼", "panda"],
            ["🐸", "rana"],
            ["🐵", "mono"],
            ["🐧", "pingüino"],
            ["🦄", "unicornio"],
            ["🐉", "dragón"],
            ["🦋", "mariposa"],
            ["🌹", "rosa flor"],
            ["🌻", "girasol"],
            ["🌿", "planta hoja"],
            ["🌙", "luna"],
            ["☀️", "sol"],
            ["🌈", "arcoíris"],
            ["❄️", "nieve"],
            ["🌊", "ola agua"],
            ["🍀", "trébol suerte"]
        ]
    },
    {
        id: "comida",
        label: "Comida",
        emojis: [
            ["🍕", "pizza"],
            ["🍔", "hamburguesa"],
            ["🌮", "taco"],
            ["🍟", "papas fritas"],
            ["🍣", "sushi"],
            ["🍩", "dona"],
            ["🍪", "galleta"],
            ["🍫", "chocolate"],
            ["🍦", "helado"],
            ["🍉", "sandía"],
            ["☕", "café"],
            ["🧋", "té boba"],
            ["🍺", "cerveza"],
            ["🥂", "brindis champán"]
        ]
    },
    {
        id: "objetos",
        label: "Objetos y símbolos",
        emojis: [
            ["🎮", "juego joystick"],
            ["🕹️", "arcade"],
            ["🎵", "música"],
            ["🎧", "auriculares"],
            ["🎬", "cine claqueta"],
            ["📷", "cámara"],
            ["💻", "computadora"],
            ["🖥️", "monitor"],
            ["⌨️", "teclado"],
            ["🖱️", "mouse"],
            ["🐛", "bug error"],
            ["🛠️", "herramientas"],
            ["⚙️", "engranaje config"],
            ["🧪", "probeta test"],
            ["🚀", "cohete lanzamiento"],
            ["💡", "idea"],
            ["📌", "pin"],
            ["🔗", "link cadena"],
            ["🔒", "candado privado"],
            ["🔓", "candado abierto"],
            ["✅", "check hecho"],
            ["❌", "cruz no"],
            ["⚠️", "advertencia"],
            ["❓", "pregunta"],
            ["❗", "exclamación"],
            ["💯", "cien perfecto"],
            ["🏆", "trofeo"],
            ["🥇", "medalla oro"],
            ["🎯", "diana objetivo"],
            ["🧠", "cerebro"],
            ["👾", "alien juego"],
            ["💤", "sueño"],
            ["🗿", "moai"],
            ["💀", "calavera"]
        ]
    }
];

const ALL_EMOJIS = EMOJI_GROUPS.flatMap((group) =>
    group.emojis.map(([char, keywords]) => ({ char, keywords, group: group.id, groupLabel: group.label }))
);

export function searchEmojis(value) {
    const text = String(value || "").trim().toLowerCase();
    if (!text) {
        return ALL_EMOJIS;
    }
    return ALL_EMOJIS.filter((entry) =>
        entry.char.includes(text)
        || entry.keywords.includes(text)
        || entry.groupLabel.toLowerCase().includes(text));
}
