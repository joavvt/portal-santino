# Portal Santino

Portal de gestão da Barbearia Santino: caixa do dia, clientes para chamar, análise, plano anual e financeiro.

- `index.html`: o portal inteiro (HTML, CSS e JavaScript, sem etapa de build).
- `logo.js`: o logo embutido.
- `dados.js`: dados da agenda e dos clientes. **Não entra no repositório** (está no `.gitignore`). Sem ele a página abre com um aviso.

- `config.js`: endereço e chave pública do banco (Supabase). A chave pública só funciona com login; os dados são protegidos pelas regras de acesso em `supabase/schema.sql`.
- `vendor/supabase.js`: biblioteca do Supabase para o navegador.

Estado atual: login real e dados no banco. Lançamentos, despesas, vendas, mensalistas e ajustes são gravados no Supabase. A agenda e a base de clientes entram por importação feita pelo admin. Próxima etapa: leitura automática do Google Agenda.
