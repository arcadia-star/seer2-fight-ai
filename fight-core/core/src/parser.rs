use crate::ast::{ArrowBody, AssignOp, BinOp, CallArg, Expr, Program, Stmt, UnaryOp};
use std::sync::Arc;

#[derive(Debug, Clone, PartialEq)]
enum TokenKind {
    // Literals & identifiers
    Num(f64),
    Str(String),
    Ident(String),

    // Keywords
    Const,
    Let,
    If,
    Else,
    For,
    Of,
    Return,
    Break,
    Continue,
    True,
    False,
    Null,

    // Multi-char operators
    EqEq,     // == or ===
    BangEq,   // != or !==
    LtEq,     // <=
    GtEq,     // >=
    AndAnd,   // &&
    OrOr,     // ||
    Arrow,    // =>
    PlusEq,   // +=
    MinusEq,  // -=
    StarEq,   // *=
    SlashEq,  // /=
    PercentEq,// %=

    // Single-char operators & punctuation
    Plus,
    Minus,
    Star,
    Slash,
    Percent,
    Bang,
    Lt,
    Gt,
    Eq,
    Question,
    Colon,
    LParen,
    RParen,
    LBrace,
    RBrace,
    LBracket,
    RBracket,
    Comma,
    Semicolon,
    Dot,

    Eof,
}

#[derive(Debug, Clone)]
struct Token {
    kind: TokenKind,
    line: usize,
    col: usize,
}

fn is_typed_literal_prefix(ident: &str) -> bool {
    matches!(
        ident,
        "skill"
            | "buff"
            | "emblem"
            | "item"
            | "weather"
            | "system"
            | "petType"
            | "petSex"
            | "petCharacter"
            | "skillCategory"
            | "hurtCategory"
            | "itemCategory"
    )
}

fn is_ident_start(ch: char) -> bool {
    ch.is_alphabetic() || ch == '_' || ch == '$'
}

fn is_ident_continue(ch: char) -> bool {
    ch.is_alphanumeric() || ch == '_' || ch == '$'
}

fn tokenize(src: &str) -> Result<Vec<Token>, String> {
    let chars: Vec<char> = src.chars().collect();
    let n = chars.len();
    let mut i = 0;
    let mut line = 1usize;
    let mut col = 1usize;
    let mut tokens = Vec::new();

    while i < n {
        let ch = chars[i];

        // Whitespace
        if ch.is_whitespace() {
            if ch == '\n' {
                line += 1;
                col = 1;
            } else {
                col += 1;
            }
            i += 1;
            continue;
        }

        // Line comment //
        if ch == '/' && i + 1 < n && chars[i + 1] == '/' {
            i += 2;
            col += 2;
            while i < n && chars[i] != '\n' {
                i += 1;
                col += 1;
            }
            continue;
        }

        // Block comment /* ... */
        if ch == '/' && i + 1 < n && chars[i + 1] == '*' {
            i += 2;
            col += 2;
            while i + 1 < n && !(chars[i] == '*' && chars[i + 1] == '/') {
                if chars[i] == '\n' {
                    line += 1;
                    col = 1;
                } else {
                    col += 1;
                }
                i += 1;
            }
            if i + 1 < n {
                i += 2;
                col += 2;
            }
            continue;
        }

        let start_line = line;
        let start_col = col;

        // String literal
        if ch == '"' || ch == '\'' {
            let quote = ch;
            i += 1;
            col += 1;
            let mut s = String::new();
            while i < n && chars[i] != quote {
                let c = chars[i];
                if c == '\\' && i + 1 < n {
                    let next = chars[i + 1];
                    match next {
                        'n' => s.push('\n'),
                        'r' => s.push('\r'),
                        't' => s.push('\t'),
                        '\\' => s.push('\\'),
                        '"' => s.push('"'),
                        '\'' => s.push('\''),
                        other => s.push(other),
                    }
                    i += 2;
                    col += 2;
                } else {
                    if c == '\n' {
                        line += 1;
                        col = 1;
                    } else {
                        col += 1;
                    }
                    s.push(c);
                    i += 1;
                }
            }
            if i >= n {
                return Err(format!("Unterminated string at {}:{}", start_line, start_col));
            }
            i += 1;
            col += 1;
            tokens.push(Token {
                kind: TokenKind::Str(s),
                line: start_line,
                col: start_col,
            });
            continue;
        }

        // Number literal
        if ch.is_ascii_digit() {
            let mut s = String::new();
            while i < n && chars[i].is_ascii_digit() {
                s.push(chars[i]);
                i += 1;
                col += 1;
            }
            if i + 1 < n && chars[i] == '.' && chars[i + 1].is_ascii_digit() {
                s.push('.');
                i += 1;
                col += 1;
                while i < n && chars[i].is_ascii_digit() {
                    s.push(chars[i]);
                    i += 1;
                    col += 1;
                }
            }
            let num: f64 = s
                .parse()
                .map_err(|_| format!("Invalid number '{}' at {}:{}", s, start_line, start_col))?;
            tokens.push(Token {
                kind: TokenKind::Num(num),
                line: start_line,
                col: start_col,
            });
            continue;
        }

        // Identifier, keyword, or typed entity literal (`buff:03013`, `skill:10774`, etc.)
        if is_ident_start(ch) {
            let mut s = String::new();
            while i < n && is_ident_continue(chars[i]) {
                s.push(chars[i]);
                i += 1;
                col += 1;
            }

            // Check typed entity literal: `<prefix>:<digits>`
            if is_typed_literal_prefix(&s)
                && i + 1 < n
                && chars[i] == ':'
                && chars[i + 1].is_ascii_digit()
            {
                i += 1;
                col += 1;
                let mut digits = String::new();
                while i < n && chars[i].is_ascii_digit() {
                    digits.push(chars[i]);
                    i += 1;
                    col += 1;
                }
                let val: i64 = digits.parse().map_err(|_| {
                    format!(
                        "Invalid typed literal '{}:{}' at {}:{}",
                        s, digits, start_line, start_col
                    )
                })?;
                tokens.push(Token {
                    kind: TokenKind::Num(val as f64),
                    line: start_line,
                    col: start_col,
                });
                continue;
            }

            let kind = match s.as_str() {
                "const" => TokenKind::Const,
                "let" => TokenKind::Let,
                "if" => TokenKind::If,
                "else" => TokenKind::Else,
                "for" => TokenKind::For,
                "of" => TokenKind::Of,
                "return" => TokenKind::Return,
                "break" => TokenKind::Break,
                "continue" => TokenKind::Continue,
                "true" => TokenKind::True,
                "false" => TokenKind::False,
                "null" => TokenKind::Null,
                _ => TokenKind::Ident(s),
            };
            tokens.push(Token {
                kind,
                line: start_line,
                col: start_col,
            });
            continue;
        }

        // Operators & punctuation
        let next = if i + 1 < n { Some(chars[i + 1]) } else { None };
        let next2 = if i + 2 < n { Some(chars[i + 2]) } else { None };

        let (kind, len) = match (ch, next, next2) {
            ('=', Some('='), Some('=')) => (TokenKind::EqEq, 3),
            ('!', Some('='), Some('=')) => (TokenKind::BangEq, 3),
            ('=', Some('='), _) => (TokenKind::EqEq, 2),
            ('!', Some('='), _) => (TokenKind::BangEq, 2),
            ('<', Some('='), _) => (TokenKind::LtEq, 2),
            ('>', Some('='), _) => (TokenKind::GtEq, 2),
            ('&', Some('&'), _) => (TokenKind::AndAnd, 2),
            ('|', Some('|'), _) => (TokenKind::OrOr, 2),
            ('=', Some('>'), _) => (TokenKind::Arrow, 2),
            ('+', Some('='), _) => (TokenKind::PlusEq, 2),
            ('-', Some('='), _) => (TokenKind::MinusEq, 2),
            ('*', Some('='), _) => (TokenKind::StarEq, 2),
            ('/', Some('='), _) => (TokenKind::SlashEq, 2),
            ('%', Some('='), _) => (TokenKind::PercentEq, 2),
            ('+', _, _) => (TokenKind::Plus, 1),
            ('-', _, _) => (TokenKind::Minus, 1),
            ('*', _, _) => (TokenKind::Star, 1),
            ('/', _, _) => (TokenKind::Slash, 1),
            ('%', _, _) => (TokenKind::Percent, 1),
            ('!', _, _) => (TokenKind::Bang, 1),
            ('<', _, _) => (TokenKind::Lt, 1),
            ('>', _, _) => (TokenKind::Gt, 1),
            ('=', _, _) => (TokenKind::Eq, 1),
            ('?', _, _) => (TokenKind::Question, 1),
            (':', _, _) => (TokenKind::Colon, 1),
            ('(', _, _) => (TokenKind::LParen, 1),
            (')', _, _) => (TokenKind::RParen, 1),
            ('{', _, _) => (TokenKind::LBrace, 1),
            ('}', _, _) => (TokenKind::RBrace, 1),
            ('[', _, _) => (TokenKind::LBracket, 1),
            (']', _, _) => (TokenKind::RBracket, 1),
            (',', _, _) => (TokenKind::Comma, 1),
            (';', _, _) => (TokenKind::Semicolon, 1),
            ('.', _, _) => (TokenKind::Dot, 1),
            _ => {
                return Err(format!(
                    "Unexpected character '{}' at {}:{}",
                    ch, start_line, start_col
                ));
            }
        };
        i += len;
        col += len;
        tokens.push(Token {
            kind,
            line: start_line,
            col: start_col,
        });
    }

    tokens.push(Token {
        kind: TokenKind::Eof,
        line,
        col,
    });
    Ok(tokens)
}

struct Parser {
    tokens: Vec<Token>,
    pos: usize,
}

impl Parser {
    fn new(tokens: Vec<Token>) -> Self {
        Self { tokens, pos: 0 }
    }

    fn peek(&self) -> &Token {
        &self.tokens[self.pos]
    }

    fn peek_at(&self, offset: usize) -> &Token {
        let idx = (self.pos + offset).min(self.tokens.len() - 1);
        &self.tokens[idx]
    }

    fn advance(&mut self) -> Token {
        let tok = self.tokens[self.pos].clone();
        if self.pos + 1 < self.tokens.len() {
            self.pos += 1;
        }
        tok
    }

    fn eat(&mut self, kind: &TokenKind) -> bool {
        if &self.peek().kind == kind {
            self.advance();
            true
        } else {
            false
        }
    }

    fn expect(&mut self, kind: &TokenKind) -> Result<Token, String> {
        if &self.peek().kind == kind {
            Ok(self.advance())
        } else {
            let t = self.peek();
            Err(format!(
                "Expected {:?}, found {:?} at {}:{}",
                kind, t.kind, t.line, t.col
            ))
        }
    }

    fn expect_ident(&mut self) -> Result<String, String> {
        let t = self.advance();
        match t.kind {
            TokenKind::Ident(s) => Ok(s),
            other => Err(format!(
                "Expected identifier, found {:?} at {}:{}",
                other, t.line, t.col
            )),
        }
    }

    fn expect_prop_name(&mut self) -> Result<String, String> {
        let t = self.advance();
        match t.kind {
            TokenKind::Ident(s) => Ok(s),
            TokenKind::Str(s) => Ok(s),
            TokenKind::Of => Ok("of".to_string()),
            TokenKind::Const => Ok("const".to_string()),
            TokenKind::Let => Ok("let".to_string()),
            TokenKind::If => Ok("if".to_string()),
            TokenKind::Else => Ok("else".to_string()),
            TokenKind::For => Ok("for".to_string()),
            TokenKind::Return => Ok("return".to_string()),
            TokenKind::Break => Ok("break".to_string()),
            TokenKind::Continue => Ok("continue".to_string()),
            TokenKind::True => Ok("true".to_string()),
            TokenKind::False => Ok("false".to_string()),
            TokenKind::Null => Ok("null".to_string()),
            other => Err(format!(
                "Expected property name, found {:?} at {}:{}",
                other, t.line, t.col
            )),
        }
    }

    fn parse_program(&mut self) -> Result<Vec<Stmt>, String> {
        let mut stmts = Vec::new();
        while self.peek().kind != TokenKind::Eof {
            if self.eat(&TokenKind::Semicolon) {
                continue;
            }
            stmts.push(self.parse_stmt()?);
        }
        Ok(stmts)
    }

    fn parse_block_stmts(&mut self) -> Result<Vec<Stmt>, String> {
        self.expect(&TokenKind::LBrace)?;
        let mut stmts = Vec::new();
        while self.peek().kind != TokenKind::RBrace && self.peek().kind != TokenKind::Eof {
            if self.eat(&TokenKind::Semicolon) {
                continue;
            }
            stmts.push(self.parse_stmt()?);
        }
        self.expect(&TokenKind::RBrace)?;
        Ok(stmts)
    }

    fn parse_stmt(&mut self) -> Result<Stmt, String> {
        match &self.peek().kind {
            TokenKind::LBrace => Ok(Stmt::Block(self.parse_block_stmts()?)),
            TokenKind::Const | TokenKind::Let => {
                self.advance();
                let name = self.expect_ident()?;
                self.expect(&TokenKind::Eq)?;
                let init = self.parse_expr()?;
                self.eat(&TokenKind::Semicolon);
                Ok(Stmt::VarDecl { name, init })
            }
            TokenKind::If => {
                self.advance();
                self.expect(&TokenKind::LParen)?;
                let cond = self.parse_expr()?;
                self.expect(&TokenKind::RParen)?;
                let then_branch = Box::new(self.parse_stmt()?);
                let else_branch = if self.eat(&TokenKind::Else) {
                    Some(Box::new(self.parse_stmt()?))
                } else {
                    None
                };
                Ok(Stmt::If {
                    cond,
                    then_branch,
                    else_branch,
                })
            }
            TokenKind::For => self.parse_for_stmt(),
            TokenKind::Return => {
                let ret_tok = self.advance();
                let next = self.peek();
                let has_expr = !matches!(
                    next.kind,
                    TokenKind::Semicolon | TokenKind::RBrace | TokenKind::Eof
                ) && next.line == ret_tok.line;
                let expr = if has_expr {
                    Some(self.parse_expr()?)
                } else {
                    None
                };
                self.eat(&TokenKind::Semicolon);
                Ok(Stmt::Return(expr))
            }
            TokenKind::Break => {
                self.advance();
                self.eat(&TokenKind::Semicolon);
                Ok(Stmt::Break)
            }
            TokenKind::Continue => {
                self.advance();
                self.eat(&TokenKind::Semicolon);
                Ok(Stmt::Continue)
            }
            _ => {
                let expr = self.parse_expr()?;
                self.eat(&TokenKind::Semicolon);
                Ok(Stmt::ExprStmt(expr))
            }
        }
    }

    fn parse_for_stmt(&mut self) -> Result<Stmt, String> {
        self.expect(&TokenKind::For)?;
        self.expect(&TokenKind::LParen)?;

        // Check `for (const/let x of iter)`
        let is_for_of = matches!(self.peek().kind, TokenKind::Const | TokenKind::Let)
            && matches!(self.peek_at(1).kind, TokenKind::Ident(_))
            && self.peek_at(2).kind == TokenKind::Of;

        if is_for_of {
            self.advance(); // const/let
            let var = self.expect_ident()?;
            self.expect(&TokenKind::Of)?;
            let iter = self.parse_expr()?;
            self.expect(&TokenKind::RParen)?;
            let body = Box::new(self.parse_stmt()?);
            return Ok(Stmt::ForOf { var, iter, body });
        }

        // Classic `for (init; cond; step) body`
        let init = if self.eat(&TokenKind::Semicolon) {
            None
        } else if matches!(self.peek().kind, TokenKind::Const | TokenKind::Let) {
            self.advance();
            let name = self.expect_ident()?;
            self.expect(&TokenKind::Eq)?;
            let expr = self.parse_expr()?;
            self.expect(&TokenKind::Semicolon)?;
            Some(Box::new(Stmt::VarDecl { name, init: expr }))
        } else {
            let expr = self.parse_expr()?;
            self.expect(&TokenKind::Semicolon)?;
            Some(Box::new(Stmt::ExprStmt(expr)))
        };

        let cond = if self.eat(&TokenKind::Semicolon) {
            None
        } else {
            let c = self.parse_expr()?;
            self.expect(&TokenKind::Semicolon)?;
            Some(c)
        };

        let step = if self.eat(&TokenKind::RParen) {
            None
        } else {
            let s = self.parse_expr()?;
            self.expect(&TokenKind::RParen)?;
            Some(s)
        };

        let body = Box::new(self.parse_stmt()?);
        Ok(Stmt::ForLoop {
            init,
            cond,
            step,
            body,
        })
    }

    fn parse_expr(&mut self) -> Result<Expr, String> {
        self.parse_assignment()
    }

    /// Look ahead to check if current position is an arrow function parameter list followed by `=>`.
    fn try_consume_arrow_params(&mut self) -> Option<Vec<String>> {
        // Case 1: `x => ...`
        if let TokenKind::Ident(name) = &self.peek().kind {
            if self.peek_at(1).kind == TokenKind::Arrow {
                let n = name.clone();
                self.advance(); // ident
                self.advance(); // =>
                return Some(vec![n]);
            }
        }

        // Case 2: `(...) => ...`
        if self.peek().kind != TokenKind::LParen {
            return None;
        }
        let mut offset = 1usize;
        let mut params = Vec::new();
        if self.peek_at(offset).kind == TokenKind::RParen {
            offset += 1;
        } else {
            loop {
                match &self.peek_at(offset).kind {
                    TokenKind::Ident(s) => {
                        params.push(s.clone());
                        offset += 1;
                    }
                    _ => return None,
                }
                if self.peek_at(offset).kind == TokenKind::Comma {
                    offset += 1;
                    continue;
                }
                if self.peek_at(offset).kind == TokenKind::RParen {
                    offset += 1;
                    break;
                }
                return None;
            }
        }
        if self.peek_at(offset).kind == TokenKind::Arrow {
            self.pos += offset + 1;
            Some(params)
        } else {
            None
        }
    }

    fn parse_assignment(&mut self) -> Result<Expr, String> {
        if let Some(params) = self.try_consume_arrow_params() {
            let body = if self.peek().kind == TokenKind::LBrace {
                ArrowBody::Block(self.parse_block_stmts()?)
            } else {
                ArrowBody::Expr(self.parse_assignment()?)
            };
            return Ok(Expr::Arrow {
                params,
                body: Arc::new(body),
            });
        }

        let lhs = self.parse_ternary()?;
        let op = match self.peek().kind {
            TokenKind::Eq => Some(AssignOp::Assign),
            TokenKind::PlusEq => Some(AssignOp::AddAssign),
            TokenKind::MinusEq => Some(AssignOp::SubAssign),
            TokenKind::StarEq => Some(AssignOp::MulAssign),
            TokenKind::SlashEq => Some(AssignOp::DivAssign),
            TokenKind::PercentEq => Some(AssignOp::ModAssign),
            _ => None,
        };
        if let Some(assign_op) = op {
            self.advance();
            let rhs = self.parse_assignment()?;
            return Ok(Expr::Assign {
                target: Box::new(lhs),
                op: assign_op,
                value: Box::new(rhs),
            });
        }
        Ok(lhs)
    }

    fn parse_ternary(&mut self) -> Result<Expr, String> {
        let cond = self.parse_or()?;
        if self.eat(&TokenKind::Question) {
            let then_expr = self.parse_assignment()?;
            self.expect(&TokenKind::Colon)?;
            let else_expr = self.parse_assignment()?;
            return Ok(Expr::Ternary {
                cond: Box::new(cond),
                then_expr: Box::new(then_expr),
                else_expr: Box::new(else_expr),
            });
        }
        Ok(cond)
    }

    fn parse_or(&mut self) -> Result<Expr, String> {
        let mut left = self.parse_and()?;
        while self.eat(&TokenKind::OrOr) {
            let right = self.parse_and()?;
            left = Expr::Binary {
                op: BinOp::Or,
                left: Box::new(left),
                right: Box::new(right),
            };
        }
        Ok(left)
    }

    fn parse_and(&mut self) -> Result<Expr, String> {
        let mut left = self.parse_equality()?;
        while self.eat(&TokenKind::AndAnd) {
            let right = self.parse_equality()?;
            left = Expr::Binary {
                op: BinOp::And,
                left: Box::new(left),
                right: Box::new(right),
            };
        }
        Ok(left)
    }

    fn parse_equality(&mut self) -> Result<Expr, String> {
        let mut left = self.parse_comparison()?;
        loop {
            let op = match self.peek().kind {
                TokenKind::EqEq => BinOp::Eq,
                TokenKind::BangEq => BinOp::Ne,
                _ => break,
            };
            self.advance();
            let right = self.parse_comparison()?;
            left = Expr::Binary {
                op,
                left: Box::new(left),
                right: Box::new(right),
            };
        }
        Ok(left)
    }

    fn parse_comparison(&mut self) -> Result<Expr, String> {
        let mut left = self.parse_additive()?;
        loop {
            let op = match self.peek().kind {
                TokenKind::Lt => BinOp::Lt,
                TokenKind::LtEq => BinOp::Le,
                TokenKind::Gt => BinOp::Gt,
                TokenKind::GtEq => BinOp::Ge,
                _ => break,
            };
            self.advance();
            let right = self.parse_additive()?;
            left = Expr::Binary {
                op,
                left: Box::new(left),
                right: Box::new(right),
            };
        }
        Ok(left)
    }

    fn parse_additive(&mut self) -> Result<Expr, String> {
        let mut left = self.parse_multiplicative()?;
        loop {
            let op = match self.peek().kind {
                TokenKind::Plus => BinOp::Add,
                TokenKind::Minus => BinOp::Sub,
                _ => break,
            };
            self.advance();
            let right = self.parse_multiplicative()?;
            left = Expr::Binary {
                op,
                left: Box::new(left),
                right: Box::new(right),
            };
        }
        Ok(left)
    }

    fn parse_multiplicative(&mut self) -> Result<Expr, String> {
        let mut left = self.parse_unary()?;
        loop {
            let op = match self.peek().kind {
                TokenKind::Star => BinOp::Mul,
                TokenKind::Slash => BinOp::Div,
                TokenKind::Percent => BinOp::Mod,
                _ => break,
            };
            self.advance();
            let right = self.parse_unary()?;
            left = Expr::Binary {
                op,
                left: Box::new(left),
                right: Box::new(right),
            };
        }
        Ok(left)
    }

    fn parse_unary(&mut self) -> Result<Expr, String> {
        match self.peek().kind {
            TokenKind::Bang => {
                self.advance();
                Ok(Expr::Unary {
                    op: UnaryOp::Not,
                    expr: Box::new(self.parse_unary()?),
                })
            }
            TokenKind::Minus => {
                self.advance();
                Ok(Expr::Unary {
                    op: UnaryOp::Neg,
                    expr: Box::new(self.parse_unary()?),
                })
            }
            TokenKind::Plus => {
                self.advance();
                Ok(Expr::Unary {
                    op: UnaryOp::Pos,
                    expr: Box::new(self.parse_unary()?),
                })
            }
            _ => self.parse_postfix(),
        }
    }

    fn parse_postfix(&mut self) -> Result<Expr, String> {
        let mut expr = self.parse_primary()?;
        loop {
            match self.peek().kind {
                TokenKind::Dot => {
                    self.advance();
                    let prop = self.expect_prop_name()?;
                    expr = Expr::Member {
                        object: Box::new(expr),
                        prop,
                    };
                }
                TokenKind::LBracket => {
                    self.advance();
                    let index = self.parse_expr()?;
                    self.expect(&TokenKind::RBracket)?;
                    expr = Expr::Index {
                        object: Box::new(expr),
                        index: Box::new(index),
                    };
                }
                TokenKind::LParen => {
                    self.advance();
                    let mut args = Vec::new();
                    while self.peek().kind != TokenKind::RParen
                        && self.peek().kind != TokenKind::Eof
                    {
                        // Check DSL named argument: `name = expr`
                        let is_named = matches!(self.peek().kind, TokenKind::Ident(_))
                            && self.peek_at(1).kind == TokenKind::Eq;
                        if is_named {
                            let name = self.expect_ident()?;
                            self.expect(&TokenKind::Eq)?;
                            let value = self.parse_assignment()?;
                            args.push(CallArg::Named { name, value });
                        } else {
                            args.push(CallArg::Positional(self.parse_assignment()?));
                        }
                        if !self.eat(&TokenKind::Comma) {
                            break;
                        }
                    }
                    self.expect(&TokenKind::RParen)?;
                    expr = Expr::Call {
                        callee: Box::new(expr),
                        args,
                    };
                }
                _ => break,
            }
        }
        Ok(expr)
    }

    fn parse_primary(&mut self) -> Result<Expr, String> {
        let tok = self.peek().clone();
        match tok.kind {
            TokenKind::Num(v) => {
                self.advance();
                Ok(Expr::Num(v))
            }
            TokenKind::Str(s) => {
                self.advance();
                Ok(Expr::Str(s))
            }
            TokenKind::True => {
                self.advance();
                Ok(Expr::Bool(true))
            }
            TokenKind::False => {
                self.advance();
                Ok(Expr::Bool(false))
            }
            TokenKind::Null => {
                self.advance();
                Ok(Expr::Null)
            }
            TokenKind::Ident(s) => {
                self.advance();
                Ok(Expr::Ident(s))
            }
            TokenKind::LParen => {
                self.advance();
                let inner = self.parse_expr()?;
                self.expect(&TokenKind::RParen)?;
                Ok(inner)
            }
            TokenKind::LBrace => {
                self.advance();
                let mut fields = Vec::new();
                while self.peek().kind != TokenKind::RBrace && self.peek().kind != TokenKind::Eof {
                    let key = self.expect_prop_name()?;
                    self.expect(&TokenKind::Colon)?;
                    let val = self.parse_assignment()?;
                    fields.push((key, val));
                    if !self.eat(&TokenKind::Comma) {
                        break;
                    }
                }
                self.expect(&TokenKind::RBrace)?;
                Ok(Expr::Object(fields))
            }
            other => Err(format!(
                "Unexpected token {:?} at {}:{}",
                other, tok.line, tok.col
            )),
        }
    }
}

pub fn parse_program(code: &str) -> Result<Program, String> {
    let tokens = tokenize(code)?;
    let mut parser = Parser::new(tokens);
    let stmts = parser.parse_program()?;
    Ok(Arc::new(stmts))
}
