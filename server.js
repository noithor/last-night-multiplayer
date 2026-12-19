
const express = require("express");
const http = require("http");
const { Server } = require("socket.io");
const crypto = require("crypto");
const path = require("path");

const app = express();
const servidor = http.createServer(app);
const io = new Server(servidor);

const PORTA = 3000;
const MAX_JOGADORES = 4;
const salas = new Map();

app.use(express.static(path.join(__dirname, "public")));

function gerarCodigo() {
    let codigo;
    do {
        codigo = crypto.randomBytes(3).toString("hex").toUpperCase();
    } while (salas.has(codigo));
    return codigo;
}

function limparNome(nome) {
    return String(nome || "Jogador")
        .replace(/[<>]/g, "")
        .trim()
        .slice(0, 16) || "Jogador";
}

function jogadoresDaSala(sala) {
    return [...sala.jogadores.values()];
}

function atualizarSala(codigo) {
    const sala = salas.get(codigo);
    if (!sala) return;

    io.to(codigo).emit("atualizar-jogadores", {
        codigo,
        jogadores: jogadoresDaSala(sala),
        anfitriao: sala.anfitriao,
        partidaIniciada: sala.partidaIniciada
    });
}

function removerJogador(socket) {
    const codigo = socket.data.codigoSala;
    if (!codigo) return;

    const sala = salas.get(codigo);
    socket.data.codigoSala = null;

    if (!sala) return;

    sala.jogadores.delete(socket.id);
    socket.leave(codigo);

    if (sala.jogadores.size === 0) {
        salas.delete(codigo);
        console.log("Sala encerrada:", codigo);
        return;
    }

    if (sala.anfitriao === socket.id) {
        sala.anfitriao = sala.jogadores.keys().next().value;
        sala.partidaIniciada = false;
        sala.estadoPartida = null;

        io.to(codigo).emit("novo-anfitriao", {
            anfitriao: sala.anfitriao
        });
    }

    atualizarSala(codigo);
}

io.on("connection", socket => {
    console.log("Conectado:", socket.id);

    socket.on("criar-sala", (nome, resposta) => {
        if (socket.data.codigoSala) {
            resposta?.({ ok: false, erro: "Você já está em uma sala." });
            return;
        }

        const codigo = gerarCodigo();

        const jogador = {
            id: socket.id,
            nome: limparNome(nome),
            x: 385,
            y: 210,
            cor: "#35a7ff"
        };

        const sala = {
            anfitriao: socket.id,
            jogadores: new Map([[socket.id, jogador]]),
            partidaIniciada: false,
            estadoPartida: null
        };

        salas.set(codigo, sala);
        socket.join(codigo);
        socket.data.codigoSala = codigo;

        resposta?.({
            ok: true,
            codigo,
            jogadores: jogadoresDaSala(sala),
            anfitriao: sala.anfitriao
        });

        atualizarSala(codigo);
        console.log("Sala criada:", codigo);
    });

    socket.on("entrar-sala", (dados, resposta) => {
        if (socket.data.codigoSala) {
            resposta?.({ ok: false, erro: "Você já está em uma sala." });
            return;
        }

        const codigo = String(dados?.codigo || "").trim().toUpperCase();
        const sala = salas.get(codigo);

        if (!sala) {
            resposta?.({ ok: false, erro: "Código de sala inválido." });
            return;
        }

        if (sala.partidaIniciada) {
            resposta?.({ ok: false, erro: "A partida já começou." });
            return;
        }

        if (sala.jogadores.size >= MAX_JOGADORES) {
            resposta?.({ ok: false, erro: "Sala cheia. Máximo de 4 jogadores." });
            return;
        }

        const cores = ["#35a7ff", "#ffca3a", "#ff595e", "#8ac926"];
        const numero = sala.jogadores.size;

        const jogador = {
            id: socket.id,
            nome: limparNome(dados?.nome),
            x: 350 + numero * 35,
            y: 180 + numero * 25,
            cor: cores[numero]
        };

        sala.jogadores.set(socket.id, jogador);
        socket.join(codigo);
        socket.data.codigoSala = codigo;

        resposta?.({
            ok: true,
            codigo,
            jogadores: jogadoresDaSala(sala),
            anfitriao: sala.anfitriao
        });

        atualizarSala(codigo);
        console.log("Jogador entrou na sala:", codigo);
    });

    // Início da partida: somente o anfitrião.
    socket.on("iniciar-partida", (estadoInicial, resposta) => {
        const codigo = socket.data.codigoSala;
        const sala = salas.get(codigo);

        if (!sala) {
            resposta?.({ ok: false, erro: "Sala não encontrada." });
            return;
        }

        if (sala.anfitriao !== socket.id) {
            resposta?.({ ok: false, erro: "Somente o anfitrião pode iniciar." });
            return;
        }

        sala.partidaIniciada = true;
        sala.estadoPartida = estadoInicial || {};

        io.to(codigo).emit("partida-iniciada", {
            anfitriao: sala.anfitriao,
            estado: sala.estadoPartida,
            jogadores: jogadoresDaSala(sala)
        });

        atualizarSala(codigo);
        resposta?.({ ok: true });
    });

    // Um jogador solicita um disparo.
    // O anfitrião recebe a solicitação e cria o projétil no mundo compartilhado.
    socket.on("solicitar-disparo", dados => {
        const codigo = socket.data.codigoSala;
        const sala = salas.get(codigo);

        if (!sala || !sala.partidaIniciada) return;
        if (!sala.jogadores.has(socket.id)) return;

        const x = Number(dados?.x);
        const y = Number(dados?.y);
        const mx = Number(dados?.mx);
        const my = Number(dados?.my);
        const arma = Number(dados?.arma);

        if (![x, y, mx, my, arma].every(Number.isFinite)) return;
        if (arma < 0 || arma > 2) return;

        io.to(sala.anfitriao).emit("disparo-solicitado", {
            id: socket.id,
            x,
            y,
            mx,
            my,
            arma
        });
    });

    // O anfitrião envia o estado compartilhado.
    socket.on("atualizar-estado-partida", dados => {
        const codigo = socket.data.codigoSala;
        const sala = salas.get(codigo);

        if (!sala || !sala.partidaIniciada) return;
        if (sala.anfitriao !== socket.id) return;
        if (!dados || typeof dados !== "object") return;

        const texto = JSON.stringify(dados);
        if (texto.length > 200000) return;

        sala.estadoPartida = dados;

        socket.to(codigo).emit("estado-partida", {
            estado: dados,
            jogadores: jogadoresDaSala(sala)
        });
    });

    socket.on("mover-jogador", dados => {
        const codigo = socket.data.codigoSala;
        const sala = salas.get(codigo);
        if (!sala) return;

        const jogador = sala.jogadores.get(socket.id);
        if (!jogador) return;

        const x = Number(dados?.x);
        const y = Number(dados?.y);

        if (!Number.isFinite(x) || !Number.isFinite(y)) return;

        jogador.x = Math.max(0, Math.min(776, x));
        jogador.y = Math.max(0, Math.min(426, y));

        io.to(codigo).emit("movimento-remoto", {
            id: socket.id,
            x: jogador.x,
            y: jogador.y
        });
    });

    socket.on("sair-sala", () => removerJogador(socket));

    socket.on("disconnect", () => {
        removerJogador(socket);
        console.log("Desconectado:", socket.id);
    });
});

servidor.listen(PORTA, "0.0.0.0", () => {
    console.log("--------------------------------");
    console.log("       LAST NIGHT MULTIPLAYER");
    console.log("--------------------------------");
    console.log("Servidor iniciado!");
    console.log("http://localhost:" + PORTA);
    console.log("Máximo de jogadores:", MAX_JOGADORES);
});
