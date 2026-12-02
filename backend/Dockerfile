FROM golang:1.26-bookworm AS build
WORKDIR /src
COPY go.mod go.sum ./
RUN go mod download
COPY cmd ./cmd
COPY internal ./internal
RUN CGO_ENABLED=0 go build -trimpath -o /out/api ./cmd/api

FROM debian:bookworm-slim
RUN mkdir /data && chown 65534:65534 /data
COPY --from=build /out/api /usr/local/bin/greenlit-api
ENV DB_PATH=/data/greenlit.sqlite
USER 65534:65534
ENTRYPOINT ["/usr/local/bin/greenlit-api"]
