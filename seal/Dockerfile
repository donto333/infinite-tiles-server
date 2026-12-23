FROM alpine:3.21
RUN apk add --no-cache openssl
COPY --chmod=755 open.sh /open.sh
CMD ["/open.sh"]
