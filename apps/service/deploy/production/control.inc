proxy_set_header Host $http_host;
proxy_ssl_verify on;
proxy_ssl_trusted_certificate /opt/customers-clawer/nginx/control.crt;
proxy_ssl_name radar-control.internal;
proxy_http_version 1.1;
proxy_connect_timeout 3s;
proxy_next_upstream off;
